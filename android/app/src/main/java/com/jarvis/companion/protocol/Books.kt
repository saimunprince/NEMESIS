package com.jarvis.companion.protocol

import kotlin.math.max
import kotlin.math.min

/** A small key-value store: SharedPreferences on the phone, a map in tests. */
interface KeyValueStore {
    fun get(key: String): String?
    fun put(key: String, value: String?)
}

class MemoryStore : KeyValueStore {
    val map = HashMap<String, String>()
    override fun get(key: String): String? = map[key]
    override fun put(key: String, value: String?) {
        if (value == null) map.remove(key) else map[key] = value
    }
}

/**
 * The request counter (section 5): one for all PCs, always above the last one, and at least the
 * current time, so a counter lost with the app's data still moves forward.
 */
class RequestCounter(private val store: KeyValueStore, private val clock: () -> Long) {
    fun next(): Long {
        val last = store.get(KEY)?.toLongOrNull() ?: 0L
        val next = max(last + 1, clock())
        store.put(KEY, next.toString())
        return next
    }

    companion object {
        const val KEY = "device.counter"
    }
}

/** A session the PC started for this phone. Memory only, like the PC's side. */
data class DeviceSession(val id: String, val expiresAt: Long, val permissions: List<String>)

class SessionBook(private val clock: () -> Long) {
    private val live = HashMap<String, DeviceSession>()

    /** The session with [pc] when it still has more than a minute to run (it is renewed then). */
    fun usable(pc: String): DeviceSession? {
        val s = live[pc] ?: return null
        return if (s.expiresAt - DeviceProtocol.SESSION_EARLY_MS > clock()) s else null
    }

    fun put(pc: String, session: DeviceSession) {
        live[pc] = session
    }

    fun get(pc: String): DeviceSession? = live[pc]

    fun drop(pc: String) {
        live.remove(pc)
    }

    fun clear() = live.clear()

    fun snapshot(): Map<String, DeviceSession> = HashMap(live)
}

/** The PCs this phone is linked to, and what each lets it do. Kept on the phone. */
class LinkBook(private val store: KeyValueStore) {
    private val linked: MutableMap<String, List<String>> = read()

    private fun read(): MutableMap<String, List<String>> {
        val parsed = store.get(KEY)?.let { Json.parseOrNull(it) }.obj() ?: return LinkedHashMap()
        val out = LinkedHashMap<String, List<String>>()
        for ((pc, perms) in parsed) {
            if (!DeviceProtocol.isTarget(pc)) continue
            out[pc] = DeviceProtocol.cleanPermissions((perms as? List<*>)?.filterIsInstance<String>() ?: emptyList())
        }
        return out
    }

    private fun save() = store.put(KEY, Json.canonical(linked))

    fun isLinked(pc: String?) = pc != null && pc in linked
    fun permissions(pc: String?): List<String> = pc?.let { linked[it] } ?: emptyList()
    fun set(pc: String, permissions: List<String>) {
        linked[pc] = DeviceProtocol.cleanPermissions(permissions)
        save()
    }

    fun forget(pc: String) {
        linked.remove(pc)
        save()
    }

    fun clear() {
        linked.clear()
        save()
    }

    fun snapshot(): Map<String, List<String>> = LinkedHashMap(linked)

    companion object {
        const val KEY = "device.linked"
    }
}

/**
 * Jarvis's "ask before" questions shown on this phone, each with its time limit.
 *
 * The rule (docs/DEVICE_PROTOCOL.md section 8, and the brief): an answer goes out only while the
 * question is still in time, checked again right before the signed request is made. Nothing is
 * queued for later: an answer that could not be sent in time is dropped, never sent after a
 * reconnect. "Sent" is shown only after the PC confirmed it (device-approve-result ok).
 */
class ApprovalBook(private val clock: () -> Long) {
    enum class State { WAITING, SENDING, APPROVED, DENIED, REFUSED, EXPIRED }

    data class Approval(
        val target: String,
        val id: String,
        val question: String,
        val deadline: Long,
        val state: State,
        val answer: Boolean? = null,
        val code: String? = null,
    ) {
        val open get() = state == State.WAITING || state == State.SENDING
    }

    private val items = LinkedHashMap<String, Approval>()

    /**
     * A question from the PC. [expiresAt] is the PC's time; the phone never waits longer than
     * [MAX_WAIT_MS] (the engine's own upper limit) from when the question arrived, whatever it says.
     */
    fun asked(target: String, id: String, question: String, expiresAt: Long?, now: Long = clock()): Approval? {
        if (!DeviceProtocol.isTarget(target) || !DeviceProtocol.isApprovalId(id)) return null
        val known = items[id]
        if (known != null) return known
        val deadline = min(expiresAt ?: (now + DEFAULT_WAIT_MS), now + MAX_WAIT_MS)
        if (deadline <= now) return null
        val a = Approval(target, id, question.replace(Regex("\\s+"), " ").trim().take(400), deadline, State.WAITING)
        items[id] = a
        trim()
        return a
    }

    /** True while an answer to [id] may still be sent. */
    fun inTime(id: String, now: Long = clock()): Boolean {
        val a = items[id] ?: return false
        return a.open && now < a.deadline
    }

    /** Marks an answer as being sent; false (and nothing changes) when it is too late or done. */
    fun begin(id: String, approved: Boolean, now: Long = clock()): Boolean {
        if (!inTime(id, now)) {
            expire(now)
            return false
        }
        items[id] = items.getValue(id).copy(state = State.SENDING, answer = approved)
        return true
    }

    /** The answer did not go out (no connection, no session): back to waiting if still in time. */
    fun notSent(id: String, code: String, now: Long = clock()) {
        val a = items[id] ?: return
        if (a.state != State.SENDING) return
        items[id] = if (now < a.deadline) a.copy(state = State.WAITING, code = code) else a.copy(state = State.EXPIRED, code = code)
    }

    /** The PC's answer (device-approve-result). */
    fun result(id: String, ok: Boolean, code: String?) {
        val a = items[id] ?: return
        items[id] = when {
            ok && a.answer == true -> a.copy(state = State.APPROVED, code = null)
            ok -> a.copy(state = State.DENIED, code = null)
            else -> a.copy(state = State.REFUSED, code = code ?: "refused")
        }
    }

    /** Marks every open question past its time as expired. */
    fun expire(now: Long = clock()) {
        for ((id, a) in items.entries.toList()) {
            if (a.open && now >= a.deadline) items[id] = a.copy(state = State.EXPIRED)
        }
    }

    fun forTarget(target: String) = items.values.filter { it.target == target }
    fun get(id: String) = items[id]
    fun all(): List<Approval> = items.values.toList()
    fun clear() = items.clear()

    private fun trim() {
        while (items.size > KEEP) items.remove(items.keys.first())
    }

    companion object {
        /** The engine's default and longest wait (approval-requests.js: 90 s default, 300 s at most). */
        const val DEFAULT_WAIT_MS = 90_000L
        const val MAX_WAIT_MS = 300_000L
        const val KEEP = 30
    }
}
