package com.jarvis.companion.core

import com.jarvis.companion.protocol.ApprovalBook
import com.jarvis.companion.protocol.DeviceKey
import com.jarvis.companion.protocol.DeviceProtocol
import com.jarvis.companion.protocol.DeviceProtocol.Event
import com.jarvis.companion.protocol.DeviceProtocol.Kind
import com.jarvis.companion.protocol.DeviceProtocol.Permission
import com.jarvis.companion.protocol.DeviceSession
import com.jarvis.companion.protocol.Json
import com.jarvis.companion.protocol.KeyValueStore
import com.jarvis.companion.protocol.LinkBook
import com.jarvis.companion.protocol.RequestCounter
import com.jarvis.companion.protocol.SessionBook
import com.jarvis.companion.protocol.bool
import com.jarvis.companion.protocol.list
import com.jarvis.companion.protocol.long
import com.jarvis.companion.protocol.obj
import com.jarvis.companion.protocol.str
import com.jarvis.companion.protocol.strings
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlin.math.max
import kotlin.math.min

/** This phone's key and id (docs/DEVICE_PROTOCOL.md section 2). */
class DeviceIdentity(val deviceId: String, val key: DeviceKey) {
    val publicKeyB64: String get() = DeviceProtocol.b64(key.publicKeySpki)
}

/** Where the identity lives: the Android Keystore on the phone, software keys in tests. */
interface IdentityStore {
    /** The identity made earlier, or null. Never makes one. */
    fun load(): DeviceIdentity?

    /** Makes a new key and id (replacing any old one). Throws when no key can be kept. */
    fun create(): DeviceIdentity
}

/** New behaviour that stays off until the PC side exists. */
data class Flags(
    /** Typed messages (proposed kind "say"): a protocol v1 PC does not take them. Off. */
    val typedChat: Boolean = false,
)

data class Choice(val id: String, val name: String)

/** A PC on the account channel, from its presence entry (useRemoteLink.ts presenceOf). */
data class PcInfo(
    val id: String,
    val label: String,
    val appName: String?,
    val characters: List<Choice>,
    val activeCharacter: String?,
    val conversations: List<Choice>,
    val activeConversation: String?,
)

data class LinkingView(val pc: String, val code: String?, val since: Long)

data class TaskItem(val status: String, val goal: String, val detail: String, val done: Long, val total: Long)

data class CallView(
    val id: String,
    val pc: String,
    val phase: String,
    val name: String,
    val heard: String,
    val activity: String,
    val muted: Boolean,
    val connected: Boolean,
    val level: Float,
)

data class PhotoView(val id: String, val state: State, val reason: String? = null) {
    enum class State { SENDING, WAITING, DONE, FAILED }
}

data class ChatLine(val id: String, val text: String, val state: State, val code: String? = null) {
    enum class State { SENDING, SENT, REFUSED, NOT_SENT }
}

/** A short message for the user, by code; the screen turns it into words. */
data class Note(val code: String, val good: Boolean = false, val detail: String? = null, val at: Long = 0)

data class CompanionState(
    val channel: ChannelStatus = ChannelStatus.CLOSED,
    val channelDetail: String = "",
    val deviceId: String? = null,
    val pcs: List<PcInfo> = emptyList(),
    val target: String? = null,
    val linked: Map<String, List<String>> = emptyMap(),
    val sessions: Map<String, DeviceSession> = emptyMap(),
    val linking: LinkingView? = null,
    val tasks: List<TaskItem> = emptyList(),
    val tasksAt: Long = 0,
    val approvals: List<ApprovalBook.Approval> = emptyList(),
    val call: CallView? = null,
    val photo: PhotoView? = null,
    val chat: List<ChatLine> = emptyList(),
    val note: Note? = null,
    val stopped: Boolean = false,
    val typedChat: Boolean = false,
    val now: Long = 0,
) {
    val targetPc: PcInfo? get() = pcs.firstOrNull { it.id == target }

    fun isLinked(pc: String?): Boolean = pc != null && pc in linked

    /** What the PC lets this phone do: the live session's list, else the one kept from linking. */
    fun allowed(pc: String?, permission: String): Boolean =
        pc != null && ((sessions[pc]?.permissions ?: linked[pc]) ?: emptyList()).contains(permission)

    /** The task list, or nothing when the PC has not repeated it for [RemoteLink.TASKS_FRESH_MS]. */
    fun freshTasks(): List<TaskItem> = if (now - tasksAt < RemoteLink.TASKS_FRESH_MS) tasks else emptyList()
}

/**
 * The phone's side of Jarvis Remote, without any Android class: the account channel, linking
 * (enrolment), sessions, signed requests in order, the call's signalling, photos, approvals,
 * the task list, disconnect and the emergency stop. The screens only read [state] and call the
 * functions below; MainActivity wires the real channel, key and call engine in.
 *
 * Rules kept here (docs/DEVICE_PROTOCOL.md, docs/ANDROID_PLAN.md):
 * - Only a linked phone sends requests; each is signed, counted and timed, inside a session.
 * - Nothing is queued past its use: a request waits only for the session it needs
 *   ([SESSION_WAIT_MS]), and an approval answer is checked against its deadline right before it
 *   is signed. An answer that missed its time is shown expired and never sent after a reconnect.
 * - "Sent" or "done" is shown only after the PC said so.
 *
 * Every function runs on the [scheduler]'s thread.
 */
class RemoteLink(
    private val store: KeyValueStore,
    private val identities: IdentityStore,
    private val scheduler: Scheduler,
    private val callEngines: (() -> CallEngine)? = null,
    private val flags: Flags = Flags(),
) : RemoteChannel.Listener {
    private val _state = MutableStateFlow(CompanionState(typedChat = flags.typedChat))
    val state: StateFlow<CompanionState> = _state

    private val counter = RequestCounter(store, scheduler::now)
    private val links = LinkBook(store)
    private val sessions = SessionBook(scheduler::now)
    private val approvals = ApprovalBook(scheduler::now)

    private var channel: RemoteChannel? = null
    private var channelStatus = ChannelStatus.CLOSED
    private var channelDetail = ""
    private var identity: DeviceIdentity? = null
    private var pcs: List<PcInfo> = emptyList()
    private var preferred: String? = store.get(TARGET_KEY)
    private var linking: Linking? = null
    private val waiting = HashMap<String, SessionWait>()
    private val inFlight = LinkedHashMap<Long, Pending>()
    private var tasks: List<TaskItem> = emptyList()
    private var tasksAt = 0L
    private var tasksTimer: Cancel? = null
    private var approvalTimer: Cancel? = null
    private var call: LiveCall? = null
    private var photo: PhotoSend? = null
    private var photoView: PhotoView? = null
    private val chat = ArrayList<ChatLine>()
    private var note: Note? = null
    private var stopped = false

    private class Linking(val pc: String, val nonce: String, var code: String?, var timer: Cancel?, val since: Long)

    /** One signed request waiting for its session. */
    private class Pending(
        val kind: String,
        val body: Map<String, Any?>,
        /** Checked right before signing; false drops the request (notSent "expired"). */
        val valid: () -> Boolean = { true },
        /** It did not go out (no channel, no session, too late). */
        val notSent: (String) -> Unit = {},
        /** The PC refused it after it went out (device-refused). */
        val refused: (String) -> Unit = {},
        val sent: () -> Unit = {},
    ) {
        /** Sent once more after the PC lost its session (it restarted): never a third time. */
        var retried = false
    }

    private class SessionWait(val items: MutableList<Pending>, val timer: Cancel)

    private inner class LiveCall(val id: String, val pc: String, val engine: CallEngine) {
        var phase = "connecting"
        var name = ""
        var heard = ""
        var activity = ""
        var muted = false
        var answered = false
        var connected = false
        var level = 0f
        val outgoing = ArrayList<Map<String, Any?>>()
        var flush: Cancel? = null
        var answerTimer: Cancel? = null
    }

    private class PhotoSend(val id: String, val callId: String, val bytes: ByteArray) {
        var offset = 0
        var timer: Cancel? = null
        var pump: Cancel? = null
    }

    // ── the channel ─────────────────────────────────────────────────────────────────────────

    /** Joins the account channel (after sign-in, or after a stop). Replaces an earlier one. */
    fun start(next: RemoteChannel) {
        channel?.close()
        channel = next
        stopped = false
        // A late refusal of a request sent on the old channel must not send it again on this one.
        inFlight.clear()
        identity = identity ?: runCatching { identities.load() }.getOrNull()
        channelStatus = ChannelStatus.CONNECTING
        channelDetail = ""
        next.open(this)
        publish()
    }

    /** A refreshed sign-in token for the open channel. */
    fun updateToken(token: String) {
        channel?.updateToken(token)
    }

    override fun onStatus(status: ChannelStatus, detail: String) {
        channelStatus = status
        channelDetail = detail
        if (status != ChannelStatus.OPEN) {
            // Nothing waits for a channel that went away: those requests are dropped, not kept.
            for (pc in waiting.keys.toList()) failWaiting(pc, "no_channel")
        }
        publish()
    }

    override fun onPresence(entries: Map<String, List<Map<String, Any?>>>) {
        val seen = LinkedHashMap<String, PcInfo>()
        for (entry in entries["desktop"] ?: emptyList()) {
            val pc = readPc(entry) ?: continue
            seen.putIfAbsent(pc.id, pc)
        }
        pcs = seen.values.toList()
        if (pcs.isEmpty()) {
            tasks = emptyList()
            tasksAt = 0
        }
        publish()
    }

    override fun onBroadcast(event: String, payload: Map<String, Any?>) {
        when (event) {
            Event.ENROL_REPLY -> onEnrolReply(payload)
            Event.ENROLLED -> onEnrolled(payload)
            Event.ENROL_REFUSED -> onEnrolRefused(payload)
            Event.SESSION -> onSession(payload)
            Event.REFUSED -> onRefused(payload)
            Event.REVOKED -> if (mine(payload)) payload.str("target")?.let { forgetLink(it, "revoked") }
            Event.PERMISSIONS -> onPermissions(payload)
            Event.APPROVE_RESULT -> onApproveResult(payload)
            Event.APPROVAL_ASKED -> onApprovalAsked(payload)
            Event.SAY_RESULT -> onSayResult(payload)
            Event.ANSWER -> onAnswer(payload)
            Event.ICE -> onIce(payload)
            Event.STATE -> onCallState(payload)
            Event.HANGUP -> onHangup(payload)
            Event.TASKS -> onTasks(payload)
            else -> return
        }
        publish()
    }

    // ── which PC ─────────────────────────────────────────────────────────────────────────────

    private fun readPc(e: Map<String, Any?>): PcInfo? {
        val id = e.str("deviceId")?.takeIf { DeviceProtocol.isTarget(it) } ?: return null
        val soul = e["soul"].obj()
        val sess = e["sessions"].obj()
        fun choices(list: List<Any?>?, nameKey: String, limit: Int): List<Choice> = (list ?: emptyList()).mapNotNull { it.obj() }.mapNotNull { c ->
            val cid = c.str("id")?.takeIf { it.isNotEmpty() && it.length <= 80 } ?: return@mapNotNull null
            Choice(cid, clip(c.str(nameKey) ?: "", 80))
        }.take(limit)
        val app = e.str("app")?.takeIf { NAME_SHAPE.matches(it) }
        return PcInfo(
            id = id,
            label = clip(e.str("label") ?: "", 60).ifEmpty { "Your PC" },
            appName = app,
            characters = choices(soul?.list("characters"), "name", 40),
            activeCharacter = soul?.get("active").obj()?.str("id"),
            conversations = choices(sess?.list("list"), "title", 20),
            activeConversation = sess?.str("activeId"),
        )
    }

    /** The PC this phone talks to: the one chosen, else a linked one that is online, else the first. */
    private fun target(): String? {
        val ids = pcs.map { it.id }
        preferred?.let { if (it in ids) return it }
        return ids.firstOrNull { links.isLinked(it) } ?: ids.firstOrNull()
    }

    fun choosePc(id: String) {
        if (pcs.none { it.id == id }) return
        preferred = id
        store.put(TARGET_KEY, id)
        publish()
    }

    // ── signed requests ──────────────────────────────────────────────────────────────────────

    private fun usableChannel(): RemoteChannel? = channel?.takeIf { channelStatus == ChannelStatus.OPEN && !stopped }

    /** Sends [item] to [pc] in a live session, asking for one first when there is none. */
    private fun sendSigned(pc: String, item: Pending, mayAskSession: Boolean = true) {
        if (usableChannel() == null) return item.notSent("no_channel")
        if (identity == null) return item.notSent("not_linked")
        val live = sessions.usable(pc)
        if (live != null) return emit(pc, item, live.id)
        if (!mayAskSession) return item.notSent("no_session")
        val wait = waiting[pc]
        if (wait != null) {
            wait.items.add(item)
            return
        }
        val timer = scheduler.after(SESSION_WAIT_MS) { failWaiting(pc, "no_answer"); publish() }
        waiting[pc] = SessionWait(mutableListOf(item), timer)
        askSession(pc)
    }

    private fun askSession(pc: String) {
        emit(pc, Pending(Kind.SESSION, mapOf("target" to pc), notSent = { code -> failWaiting(pc, code) }), DeviceProtocol.randomId())
    }

    private fun failWaiting(pc: String, code: String) {
        val wait = waiting.remove(pc) ?: return
        wait.timer.cancel()
        for (item in wait.items) item.notSent(code)
    }

    private fun emit(pc: String, item: Pending, sessionId: String) {
        val ch = usableChannel() ?: return item.notSent("no_channel")
        val me = identity ?: return item.notSent("not_linked")
        if (!item.valid()) return item.notSent("expired")
        val body = LinkedHashMap(item.body).also { it["target"] = pc }
        val n = counter.next()
        val env = try {
            DeviceProtocol.signedEnvelope(me.key, me.deviceId, sessionId, n, scheduler.now(), item.kind, body, proposed = item.kind in DeviceProtocol.PROPOSED_KIND_PERMISSION)
        } catch (e: IllegalArgumentException) {
            return item.notSent("bad_request")
        } catch (e: Exception) {
            // The Keystore could not sign (key gone after a security change, for example).
            return item.notSent("sign_failed")
        }
        if (!ch.send(Event.REQUEST, env)) return item.notSent("no_channel")
        inFlight[n] = item
        while (inFlight.size > IN_FLIGHT_KEEP) inFlight.remove(inFlight.keys.first())
        item.sent()
    }

    private fun mine(p: Map<String, Any?>): Boolean = identity != null && p.str("deviceId") == identity?.deviceId

    private fun onSession(p: Map<String, Any?>) {
        if (!mine(p)) return
        val pc = p.str("target")?.takeIf { DeviceProtocol.isTarget(it) } ?: return
        val id = p.str("sessionId")?.takeIf { DeviceProtocol.isId22(it) } ?: return
        val perms = DeviceProtocol.cleanPermissions(p.strings("permissions"))
        sessions.put(pc, DeviceSession(id, p.long("expiresAt") ?: scheduler.now(), perms))
        // A session means this PC knows the phone: linked, even if "linked" was missed.
        links.set(pc, perms)
        if (linking?.pc == pc) finishLinking(Note("linked", good = true))
        val wait = waiting.remove(pc) ?: return
        wait.timer.cancel()
        for (item in wait.items) emit(pc, item, id)
    }

    private fun onRefused(p: Map<String, Any?>) {
        if (!mine(p)) return
        val pc = p.str("target") ?: return
        val code = p.str("code") ?: "refused"
        val kind = p.str("kind")
        val item = p.long("counter")?.let { inFlight.remove(it) }
        if ((code == "no_session" || code == "session_expired") && item != null && item.kind != Kind.SESSION && !item.retried) {
            // The PC forgot the session (it restarted, or the session ran out early): ask for a
            // new one and send this request once more, if it is still in time.
            sessions.drop(pc)
            item.retried = true
            return sendSigned(pc, item)
        }
        item?.let { if (it.kind != Kind.SESSION) it.refused(code) }
        if (kind == Kind.SESSION) failWaiting(pc, code)
        when (code) {
            "unknown_device", "bad_signature", "revoked" -> {
                // While the code waits for the PC user's "Codes match", the PC does not know this phone yet.
                if (linking?.pc == pc && code == "unknown_device") return
                forgetLink(pc, if (code == "revoked") "revoked" else "not_linked")
                return
            }
            "no_session", "session_expired" -> sessions.drop(pc)
        }
        if (kind == Kind.OFFER && call?.pc == pc) return endCall(REFUSED_REASON[code] ?: "network", tell = false)
        if (code == "not_permitted" || code == "stale" || code == "locked") say(code)
    }

    private fun forgetLink(pc: String, reason: String) {
        links.forget(pc)
        sessions.drop(pc)
        failWaiting(pc, reason)
        if (call?.pc == pc) endCall(reason, tell = false) else if (pc == target()) say(reason)
    }

    private fun onPermissions(p: Map<String, Any?>) {
        if (!mine(p)) return
        val pc = p.str("target") ?: return
        if (!links.isLinked(pc)) return
        val perms = DeviceProtocol.cleanPermissions(p.strings("permissions"))
        links.set(pc, perms)
        sessions.get(pc)?.let { sessions.put(pc, it.copy(permissions = perms)) }
    }

    // ── linking ──────────────────────────────────────────────────────────────────────────────

    /**
     * Asks the chosen PC to link this phone. The PC user then compares the 6-digit code on both
     * screens and confirms on the PC. Makes this phone's key on first use.
     */
    fun startLink(phoneName: String) {
        val pc = target() ?: return say("no_pc")
        if (linking != null) return
        val ch = usableChannel() ?: return say("no_channel")
        val me = identity ?: try {
            identities.create().also {
                identity = it
                // A new key: whatever was linked belonged to the old one.
                links.clear()
                sessions.clear()
            }
        } catch (e: Exception) {
            return say("no_key")
        }
        val nonce = DeviceProtocol.randomId()
        val l = Linking(pc, nonce, null, null, scheduler.now())
        linking = l
        l.timer = scheduler.after(ENROL_WAIT_MS) { if (linking === l) finishLinking(Note("link_no_answer")); publish() }
        val msg = DeviceProtocol.enrolMessage(me.deviceId, phoneName, me.publicKeyB64, nonce, pc)
        if (!ch.send(Event.ENROL, msg)) finishLinking(Note("no_channel"))
        publish()
    }

    fun cancelLink() {
        finishLinking(null)
        publish()
    }

    /** Back from the PC after confirming: a session answers whether the link went through. */
    fun checkLink() {
        val l = linking ?: return
        if (l.code == null || waiting.containsKey(l.pc) || usableChannel() == null) return
        val timer = scheduler.after(SESSION_WAIT_MS) { failWaiting(l.pc, "no_answer"); publish() }
        waiting[l.pc] = SessionWait(mutableListOf(), timer)
        askSession(l.pc)
    }

    private fun onEnrolReply(p: Map<String, Any?>) {
        val l = linking ?: return
        val me = identity ?: return
        if (!mine(p) || p.str("target") != l.pc) return
        val pcNonce = p.str("nonce")?.takeIf { DeviceProtocol.isId22(it) } ?: return
        l.code = DeviceProtocol.pairingCode(me.publicKeyB64, l.nonce, pcNonce)
        l.timer?.cancel()
        l.timer = scheduler.after(DeviceProtocol.ENROL_CODE_MS) { if (linking === l) finishLinking(Note("link_code_timeout")); publish() }
    }

    private fun onEnrolled(p: Map<String, Any?>) {
        if (!mine(p)) return
        val pc = p.str("target")?.takeIf { DeviceProtocol.isTarget(it) } ?: return
        links.set(pc, DeviceProtocol.cleanPermissions(p.strings("permissions")))
        if (linking?.pc == pc) finishLinking(Note("linked", good = true))
    }

    private fun onEnrolRefused(p: Map<String, Any?>) {
        val l = linking ?: return
        if (!mine(p) || p.str("target") != l.pc) return
        finishLinking(Note("link_refused", detail = p.str("code") ?: "rejected"))
    }

    private fun finishLinking(n: Note?) {
        linking?.timer?.cancel()
        linking = null
        if (n != null) note = n.copy(at = scheduler.now())
    }

    /** Forgets a PC on this phone only. The PC keeps the link until it is removed there. */
    fun forgetPc(pc: String) {
        if (call?.pc == pc) endCall("hangup", tell = true)
        links.forget(pc)
        sessions.drop(pc)
        failWaiting(pc, "forgotten")
        publish()
    }

    // ── conversation and character ───────────────────────────────────────────────────────────

    fun newConversation() = conversation(mapOf("action" to "new"))

    fun openConversation(id: String) {
        if (id.isEmpty() || id.length > 80) return
        conversation(mapOf("action" to "open", "sessionId" to id))
    }

    private fun conversation(body: Map<String, Any?>) {
        val pc = linkedTarget(Permission.TALK) ?: return publish()
        if (call != null) return say("busy_in_call")
        sendSigned(pc, Pending(Kind.CHAT, body, notSent = { say(it) }, refused = { say(it) }))
        publish()
    }

    fun setCharacter(id: String) {
        if (id.isEmpty() || id.length > 80) return
        val pc = linkedTarget(Permission.SETTINGS) ?: return publish()
        if (call != null) return say("busy_in_call")
        sendSigned(pc, Pending(Kind.CHARACTER, mapOf("characterId" to id), notSent = { say(it) }, refused = { say(it) }))
        publish()
    }

    /** The chosen PC when it is linked and allows [permission]; otherwise says why and gives null. */
    private fun linkedTarget(permission: String): String? {
        val pc = target() ?: run { say("no_pc"); return null }
        if (!links.isLinked(pc)) { say("not_linked"); return null }
        if (!allowed(pc, permission)) { say("not_permitted"); return null }
        return pc
    }

    private fun allowed(pc: String, permission: String): Boolean =
        (sessions.get(pc)?.permissions ?: links.permissions(pc)).contains(permission)

    // ── typed messages (proposed, off by default) ────────────────────────────────────────────

    fun sendText(raw: String) {
        val text = raw.trim()
        if (!flags.typedChat) return say("typed_chat_off")
        if (text.isEmpty()) return
        if (text.length > MAX_TEXT) return say("text_too_long")
        val pc = linkedTarget(Permission.TALK) ?: return publish()
        val id = DeviceProtocol.randomId()
        chat.add(ChatLine(id, text, ChatLine.State.SENDING))
        while (chat.size > CHAT_KEEP) chat.removeAt(0)
        sendSigned(pc, Pending(Kind.SAY, mapOf("id" to id, "text" to text),
            notSent = { code -> updateLine(id, ChatLine.State.NOT_SENT, code) },
            refused = { code -> updateLine(id, ChatLine.State.REFUSED, code) }))
        publish()
    }

    private fun updateLine(id: String, state: ChatLine.State, code: String?) {
        val i = chat.indexOfFirst { it.id == id }
        if (i >= 0) chat[i] = chat[i].copy(state = state, code = code)
    }

    private fun onSayResult(p: Map<String, Any?>) {
        if (!mine(p)) return
        val id = p.str("id") ?: return
        if (p.bool("ok") == true) updateLine(id, ChatLine.State.SENT, null) else updateLine(id, ChatLine.State.REFUSED, p.str("code") ?: "refused")
    }

    // ── approvals ────────────────────────────────────────────────────────────────────────────

    private fun onApprovalAsked(p: Map<String, Any?>) {
        val pc = p.str("target") ?: return
        // Only from a PC this phone is linked to and may answer (protocol v1 does not send this yet).
        if (!links.isLinked(pc) || !allowed(pc, Permission.APPROVE)) return
        val id = p.str("approvalId") ?: return
        approvals.asked(pc, id, p.str("question") ?: "", p.long("expiresAt"))
        scheduleApprovalTick()
    }

    /** Approve or deny one question. Goes out only while it is in time; "done" only when the PC says so. */
    fun answer(approvalId: String, approved: Boolean) {
        val a = approvals.get(approvalId) ?: return
        if (!allowed(a.target, Permission.APPROVE)) return say("not_permitted")
        if (!approvals.begin(approvalId, approved)) {
            say("approve_too_late")
            return
        }
        sendSigned(a.target, Pending(Kind.APPROVE, mapOf("approvalId" to approvalId, "approved" to approved),
            valid = { approvals.inTime(approvalId) },
            notSent = { code -> approvals.notSent(approvalId, code) },
            refused = { code -> approvals.result(approvalId, false, code) }))
        scheduleApprovalTick()
        publish()
    }

    private fun onApproveResult(p: Map<String, Any?>) {
        if (!mine(p)) return
        val id = p.str("approvalId") ?: return
        val a = approvals.get(id) ?: return
        if (p.str("target") != a.target) return
        approvals.result(id, p.bool("ok") == true, p.str("code"))
    }

    private fun scheduleApprovalTick() {
        approvalTimer?.cancel()
        approvalTimer = null
        val now = scheduler.now()
        val next = approvals.all().filter { it.open }.minOfOrNull { it.deadline } ?: return
        approvalTimer = scheduler.after(max(0L, next - now)) {
            approvals.expire()
            scheduleApprovalTick()
            publish()
        }
    }

    // ── the PC's background tasks ("Working on") ─────────────────────────────────────────────

    private fun onTasks(p: Map<String, Any?>) {
        val list = p.list("tasks") ?: emptyList()
        tasks = list.take(6).mapNotNull { it.obj() }
            .filter { it.str("status") == "running" || it.str("status") == "needs_input" }
            .map { t ->
                TaskItem(
                    status = t.str("status")!!,
                    goal = clip(t.str("goal") ?: "", 160).ifEmpty { clip(t.str("agent") ?: "", 40) },
                    detail = clip(t.str("detail") ?: "", 200),
                    done = max(0L, t.long("done") ?: 0L),
                    total = max(0L, t.long("total") ?: 0L),
                )
            }
        tasksAt = scheduler.now()
        // The list is hidden once the PC stops repeating it; redraw then.
        tasksTimer?.cancel()
        tasksTimer = scheduler.after(TASKS_FRESH_MS) { publish() }
    }

    // ── the call ─────────────────────────────────────────────────────────────────────────────

    /**
     * Calls the chosen PC. The microphone permission was granted by the user just now (the
     * screen asks first); [iceServers] are STUN plus the owner's TURN relay when there is one.
     */
    fun startCall(iceServers: List<Map<String, Any?>>) {
        if (call != null) return
        val factory = callEngines ?: return say("call_unavailable")
        val pc = linkedTarget(Permission.TALK) ?: return publish()
        if (usableChannel() == null) return say("no_channel")
        val engine = factory()
        val c = LiveCall(DeviceProtocol.randomId(), pc, engine)
        call = c
        note = null
        c.answerTimer = scheduler.after(CALL_ANSWER_MS) { if (call === c && !c.answered) endCall("no_answer", tell = true); publish() }
        engine.start(iceServers, object : CallEngine.Listener {
            override fun onOffer(sdp: String) = scheduler.post { onLocalOffer(c, sdp, iceServers); publish() }
            override fun onCandidate(candidate: Map<String, Any?>) = scheduler.post { onLocalCandidate(c, candidate) }
            override fun onConnection(state: String) = scheduler.post { onConnection(c, state); publish() }
            override fun onPhotoText(text: String) = scheduler.post { onPhotoReply(c, text); publish() }
            override fun onLevel(level: Float) = scheduler.post { if (call === c) { c.level = level.coerceIn(0f, 1f); publish() } }
            override fun onError(code: String) = scheduler.post { if (call === c) endCall(code, tell = false); publish() }
        })
        publish()
    }

    private fun onLocalOffer(c: LiveCall, sdp: String, iceServers: List<Map<String, Any?>>) {
        if (call !== c) return
        if (sdp.length > MAX_SDP) return endCall("network", tell = false)
        sendSigned(c.pc, Pending(Kind.OFFER, mapOf("callId" to c.id, "sdp" to sdp, "iceServers" to iceServers),
            valid = { call === c },
            notSent = { code -> if (call === c) endCall(REFUSED_REASON[code] ?: "no_answer", tell = false) }))
    }

    private fun onLocalCandidate(c: LiveCall, candidate: Map<String, Any?>) {
        if (call !== c) return
        c.outgoing.add(candidate)
        c.flush?.cancel()
        c.flush = scheduler.after(ICE_BATCH_MS) {
            if (call === c && c.outgoing.isNotEmpty()) {
                val batch = c.outgoing.take(50)
                repeat(batch.size) { c.outgoing.removeAt(0) }
                sendSigned(c.pc, Pending(Kind.ICE, mapOf("callId" to c.id, "from" to "phone", "candidates" to batch), valid = { call === c }))
            }
        }
    }

    private fun onConnection(c: LiveCall, state: String) {
        if (call !== c) return
        when (state) {
            "connected" -> c.connected = true
            "failed", "closed" -> endCall("network", tell = true)
        }
    }

    private fun onAnswer(p: Map<String, Any?>) {
        val c = call ?: return
        if (p.str("callId") != c.id || c.answered) return
        val sdp = p.str("sdp")?.takeIf { it.isNotEmpty() && it.length <= MAX_SDP } ?: return
        c.answered = true
        c.answerTimer?.cancel()
        c.engine.setAnswer(sdp)
    }

    private fun onIce(p: Map<String, Any?>) {
        val c = call ?: return
        if (p.str("callId") != c.id || p.str("from") != "desktop") return
        val list = (p.list("candidates") ?: return).take(50).mapNotNull { it.obj() }.filter { (it.str("candidate") ?: "").length in 1..2000 }
        if (list.isNotEmpty()) c.engine.addCandidates(list)
    }

    private fun onCallState(p: Map<String, Any?>) {
        val c = call ?: return
        if (p.str("callId") != c.id) return
        c.phase = p.str("phase")?.takeIf { it in PHASES } ?: "idle"
        p.str("name")?.takeIf { it.isNotEmpty() }?.let { c.name = clip(it, 60) }
        c.heard = clip(p.str("asking") ?: p.str("heard") ?: "", 300)
        c.activity = clip(p.str("activity") ?: p.str("notice") ?: "", 200)
    }

    private fun onHangup(p: Map<String, Any?>) {
        val c = call ?: return
        if (p.str("callId") != c.id || p.str("from") != "desktop") return
        endCall(p.str("reason")?.takeIf { it.length <= 40 } ?: "ended", tell = false, message = p.str("message")?.let { clip(it, 300) })
    }

    fun setMuted(muted: Boolean) {
        val c = call ?: return
        c.muted = muted
        c.engine.setMuted(muted)
        publish()
    }

    fun hangUp() {
        endCall("hangup", tell = true)
        publish()
    }

    /** Ends the call. [tell]: the PC does not know yet. */
    private fun endCall(reason: String, tell: Boolean, message: String? = null) {
        val c = call ?: return
        call = null
        c.flush?.cancel()
        c.answerTimer?.cancel()
        dropPhoto("call_ended")
        if (tell) sendSigned(c.pc, Pending(Kind.HANGUP, mapOf("callId" to c.id, "from" to "phone")), mayAskSession = false)
        try {
            c.engine.end()
        } catch (_: Exception) {
        }
        note = if (reason == "hangup") null else Note(reason, good = reason == "ended" && message == null, detail = message, at = scheduler.now())
    }

    // ── photos (the PC takes them on the call's photo line, protocol v1) ─────────────────────

    /** Sends a photo (already shrunk to JPEG by the screen) to Jarvis on the live call. */
    fun sendPhoto(bytes: ByteArray) {
        val c = call ?: return say("photo_needs_call")
        if (!allowed(c.pc, Permission.SEND_PHOTO)) return say("photo_not_permitted")
        if (photo != null) return say("photo_busy")
        if (!c.engine.photoReady()) return say("photo_not_ready")
        if (bytes.isEmpty() || bytes.size > CallWire.PHOTO_MAX_BYTES) return say("photo_too_large")
        val send = PhotoSend(DeviceProtocol.randomId(), c.id, bytes)
        if (!c.engine.sendText(Json.canonical(linkedMapOf("t" to "photo", "id" to send.id, "size" to bytes.size, "caption" to "")))) return say("photo_failed")
        photo = send
        photoView = PhotoView(send.id, PhotoView.State.SENDING)
        send.timer = scheduler.after(PHOTO_ACK_MS) { if (photo === send) finishPhoto(PhotoView.State.FAILED, "timeout"); publish() }
        pumpPhoto(c, send)
        publish()
    }

    private fun pumpPhoto(c: LiveCall, send: PhotoSend) {
        if (photo !== send || call !== c) return
        while (send.offset < send.bytes.size) {
            if (c.engine.buffered() > CallWire.PHOTO_HIGH_WATER) {
                send.pump = scheduler.after(PHOTO_PUMP_MS) { pumpPhoto(c, send); publish() }
                return
            }
            val end = min(send.bytes.size, send.offset + CallWire.PHOTO_CHUNK)
            if (!c.engine.sendBytes(send.bytes.copyOfRange(send.offset, end))) return finishPhoto(PhotoView.State.FAILED, "line_closed")
            send.offset = end
        }
        if (!c.engine.sendText(Json.canonical(linkedMapOf("t" to "end", "id" to send.id)))) return finishPhoto(PhotoView.State.FAILED, "line_closed")
        photoView = PhotoView(send.id, PhotoView.State.WAITING)
    }

    private fun onPhotoReply(c: LiveCall, text: String) {
        if (call !== c) return
        val m = Json.parseOrNull(text).obj() ?: return
        if (m.str("t") != "ack") return
        val send = photo ?: return
        if (m.str("id") != send.id) return
        if (m.bool("ok") == true) finishPhoto(PhotoView.State.DONE, null)
        else finishPhoto(PhotoView.State.FAILED, m.str("reason")?.takeIf { it in CallWire.PHOTO_REASONS } ?: "failed")
    }

    private fun finishPhoto(state: PhotoView.State, reason: String?) {
        val send = photo ?: return
        send.timer?.cancel()
        send.pump?.cancel()
        photo = null
        photoView = PhotoView(send.id, state, reason)
    }

    private fun dropPhoto(reason: String) {
        if (photo != null) finishPhoto(PhotoView.State.FAILED, reason)
    }

    // ── disconnect and emergency stop ────────────────────────────────────────────────────────

    /**
     * Stops everything this phone is doing, at once: the call ends (the PC is told while the
     * channel is still there), a photo being sent is dropped, every request still waiting is
     * dropped (none is sent later), linking is called off and the channel is left. The PC's own
     * work is not stopped from here: protocol v1 has no stop request (the PC's stop is Ctrl+Alt+Esc
     * or its Stop buttons). [emergency] only changes what the screen says.
     */
    fun stop(emergency: Boolean) {
        endCall("hangup", tell = true)
        dropPhoto("stopped")
        for (pc in waiting.keys.toList()) failWaiting(pc, "stopped")
        // Requests already sent are forgotten too: a late "no_session" for one of them must not
        // send it again after Reconnect.
        inFlight.clear()
        finishLinking(null)
        approvals.expire()
        stopped = true
        val ch = channel
        channel = null
        try {
            ch?.close()
        } catch (_: Exception) {
        }
        channelStatus = ChannelStatus.CLOSED
        note = Note(if (emergency) "stopped" else "disconnected", at = scheduler.now())
        publish()
    }

    /**
     * The account now signed in (its user id), called before [start]. The PCs this phone is
     * linked to belong to one account: when another account signs in on this phone, the earlier
     * account's links, sessions and chosen PC are forgotten here (the PCs keep them until they
     * are removed there). The same account signing in again keeps its links.
     */
    fun useAccount(userId: String) {
        if (store.get(ACCOUNT_KEY) == userId) return
        for (pc in waiting.keys.toList()) failWaiting(pc, "signed_out")
        inFlight.clear()
        links.clear()
        sessions.clear()
        preferred = null
        store.put(TARGET_KEY, null)
        store.put(ACCOUNT_KEY, userId)
        publish()
    }

    /**
     * Signed out: everything above, and the account's PCs and sessions are dropped from the
     * screen. The links stay for the same account's next sign-in; [useAccount] forgets them when
     * another account signs in.
     */
    fun signedOut() {
        stop(emergency = false)
        sessions.clear()
        pcs = emptyList()
        tasks = emptyList()
        tasksAt = 0
        approvals.clear()
        chat.clear()
        note = null
        publish()
    }

    /** A message from the screen side (a permission the user refused, a photo that would not open). */
    fun notice(code: String) = say(code)

    fun clearNote() {
        note = null
        publish()
    }

    // ── state ────────────────────────────────────────────────────────────────────────────────

    private fun say(code: String) {
        note = Note(code, at = scheduler.now())
        publish()
    }

    private fun publish() {
        val c = call
        val l = linking
        _state.value = CompanionState(
            channel = channelStatus,
            channelDetail = channelDetail,
            deviceId = identity?.deviceId,
            pcs = pcs,
            target = target(),
            linked = links.snapshot(),
            sessions = sessions.snapshot(),
            linking = l?.let { LinkingView(it.pc, it.code, it.since) },
            tasks = tasks,
            tasksAt = tasksAt,
            approvals = approvals.all().reversed(),
            call = c?.let { CallView(it.id, it.pc, it.phase, it.name, it.heard, it.activity, it.muted, it.connected, it.level) },
            photo = photoView,
            chat = chat.toList(),
            note = note,
            stopped = stopped,
            typedChat = flags.typedChat,
            now = scheduler.now(),
        )
    }

    companion object {
        const val TARGET_KEY = "pc.chosen"

        /** The account (user id) the kept links belong to. */
        const val ACCOUNT_KEY = "device.linked.account"

        // First values (19 Dec 2026), not measured; the phone page uses the same ones.
        const val SESSION_WAIT_MS = 8_000L
        const val ENROL_WAIT_MS = 15_000L
        const val TASKS_FRESH_MS = 90_000L
        const val ICE_BATCH_MS = 150L

        // First values for this app, not measured.
        const val CALL_ANSWER_MS = 30_000L
        const val PHOTO_ACK_MS = 45_000L
        const val PHOTO_PUMP_MS = 40L
        const val MAX_TEXT = 2_000
        const val CHAT_KEEP = 100
        const val IN_FLIGHT_KEEP = 64

        /** remoteLink.ts MAX_SDP. */
        const val MAX_SDP = 200_000

        val PHASES = setOf("connecting", "listening", "thinking", "speaking", "working", "idle")

        /** A refusal or failure code, as the reason a call ended. */
        val REFUSED_REASON = mapOf(
            "unknown_device" to "not_linked", "bad_signature" to "not_linked", "revoked" to "revoked",
            "not_permitted" to "not_permitted", "stale" to "stale", "no_answer" to "no_answer", "locked" to "locked",
            "no_channel" to "network",
        )

        /** The assistant name the PC announces (presence `app`), as the phone page accepts it. */
        val NAME_SHAPE = Regex("^\\p{L}[\\p{L}\\p{M}\\p{N} '-]{1,23}$")

        private fun clip(s: String, n: Int) = s.replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").trim().take(n)
    }
}
