package com.jarvis.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jarvis.companion.AccountView
import com.jarvis.companion.R
import com.jarvis.companion.core.ChatLine
import com.jarvis.companion.core.CompanionState
import com.jarvis.companion.core.RemoteLink
import com.jarvis.companion.protocol.ApprovalBook
import com.jarvis.companion.protocol.DeviceProtocol
import kotlinx.coroutines.delay
import java.text.DateFormat
import java.util.Date

// ── Talk: the call (voice both ways), the conversation and the character ──────────────────────

@Composable
fun TalkTab(state: CompanionState, link: RemoteLink, actions: Actions, dictation: DictationView, onDraft: (String) -> Unit) {
    val pc = state.targetPc
    val call = state.call
    val linked = state.isLinked(pc?.id)
    val mayTalk = state.allowed(pc?.id, "talk")
    val canCall = call == null && pc != null && linked && mayTalk && state.channel == com.jarvis.companion.core.ChannelStatus.OPEN
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(
            Modifier
                .size(240.dp)
                .clickable(enabled = canCall, interactionSource = remember { MutableInteractionSource() }, indication = null) { actions.call() },
            contentAlignment = Alignment.Center,
        ) {
            Orb(phase = call?.phase ?: "off", level = call?.level ?: 0f, modifier = Modifier.size(240.dp))
        }
        val line = when {
            call != null -> call.activity.ifEmpty { phaseText(call.phase) }
            pc == null -> t(R.string.pc_none)
            !linked -> t(R.string.talk_needs_link)
            !mayTalk -> t(R.string.talk_not_permitted)
            else -> t(R.string.talk_tap)
        }
        Text(call?.name?.ifEmpty { null } ?: pc?.characters?.firstOrNull { it.id == pc.activeCharacter }?.name ?: (pc?.appName ?: t(R.string.app_name)), color = Palette.Text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        Body(line, if (call != null) Palette.GlowSoft else Palette.Muted)
        if (call != null && call.heard.isNotEmpty()) Body(t(R.string.heard) + ": " + call.heard, Palette.Text)
        if (call != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                QuietButton(if (call.muted) t(R.string.unmute) else t(R.string.mute)) { link.setMuted(!call.muted) }
                StopButton(t(R.string.hang_up)) { link.hangUp() }
            }
        }
    }
    if (pc != null && linked) {
        Panel {
            val conversations = listOf("__new" to t(R.string.conversation_new)) + pc.conversations.map { it.id to it.name.ifEmpty { "…" } }
            Chooser(t(R.string.conversation), pc.activeConversation, conversations, enabled = call == null && mayTalk) { id ->
                if (id == "__new") link.newConversation() else link.openConversation(id)
            }
            if (pc.characters.isNotEmpty()) {
                val maySettings = state.allowed(pc.id, "settings")
                Chooser(t(R.string.character), pc.activeCharacter, pc.characters.map { it.id to it.name }, enabled = call == null && maySettings) { link.setCharacter(it) }
                if (!maySettings) Body(t(R.string.character_locked))
            }
        }
    }
    TypedPanel(state, link, actions, dictation, onDraft)
}

/** Typed messages: hidden behind TYPED_CHAT (off) until the PC takes them. */
@Composable
private fun TypedPanel(state: CompanionState, link: RemoteLink, actions: Actions, dictation: DictationView, onDraft: (String) -> Unit) {
    if (!state.typedChat) {
        Body(t(R.string.typed_off))
        return
    }
    Panel {
        Title(t(R.string.typed_title))
        for (line in state.chat.takeLast(20)) {
            Text(line.text, color = Palette.Text)
            Text(
                when (line.state) {
                    ChatLine.State.SENDING -> t(R.string.chat_sending)
                    ChatLine.State.SENT -> t(R.string.chat_sent)
                    ChatLine.State.REFUSED -> t(R.string.chat_refused, line.code ?: "")
                    ChatLine.State.NOT_SENT -> t(R.string.chat_not_sent, line.code ?: "")
                },
                color = if (line.state == ChatLine.State.SENT) Palette.Good else Palette.Muted, fontSize = 12.sp,
            )
        }
        OutlinedTextField(
            value = dictation.text,
            onValueChange = onDraft,
            label = { Text(t(R.string.typed_hint)) },
            modifier = Modifier.fillMaxWidth(),
            colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Glow, unfocusedBorderColor = Palette.Line),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            QuietButton(if (dictation.listening) t(R.string.typed_listening) else t(R.string.typed_dictate)) { actions.dictate() }
            GlowButton(t(R.string.typed_send), enabled = dictation.text.isNotBlank()) {
                link.sendText(dictation.text)
                onDraft("")
            }
        }
        dictation.error?.let {
            NoteLine(
                when (it) {
                    "unavailable" -> t(R.string.dictate_unavailable)
                    "no_match" -> t(R.string.dictate_no_match)
                    "no_permission" -> t(R.string.mic_needed)
                    else -> t(R.string.dictate_failed, it)
                },
            )
        }
    }
}

// ── Tasks: what the PC says is running or waiting ─────────────────────────────────────────────

@Composable
fun TasksTab(state: CompanionState) {
    val list = state.freshTasks()
    Panel {
        Title(t(R.string.tasks_title))
        val pc = state.target
        if (pc != null && state.isLinked(pc) && !state.allowed(pc, "progress")) Body(t(R.string.tasks_no_permission))
        if (list.isEmpty()) Body(t(R.string.tasks_empty))
        for (task in list) {
            val asks = task.status == "needs_input"
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Palette.PanelHigh).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(task.goal.ifEmpty { "…" }, color = Palette.Text, fontWeight = FontWeight.SemiBold)
                val line = when {
                    asks && task.detail.isNotEmpty() -> t(R.string.tasks_asks_detail, task.detail)
                    asks -> t(R.string.tasks_asks)
                    task.detail.isNotEmpty() -> task.detail
                    task.total > 0 -> t(R.string.tasks_step, minOf(task.done + 1, task.total).toInt(), task.total.toInt())
                    else -> t(R.string.tasks_working)
                }
                Body(line, if (asks) Palette.Amber else Palette.Muted)
                if (asks) Body(t(R.string.tasks_answer_on_pc))
                // A bar only when the PC gave real step counts.
                if (task.total > 0) LinearProgressIndicator(progress = { (task.done.toFloat() / task.total).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().height(4.dp), color = Palette.Glow, trackColor = Palette.Line)
            }
        }
    }
}

// ── Approvals: questions from Jarvis, each with its time limit ────────────────────────────────

@Composable
fun ApprovalsTab(state: CompanionState, link: RemoteLink) {
    // A real clock for the "seconds left" line; the logic checks the deadline again before sending.
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(1000)
            value = System.currentTimeMillis()
        }
    }
    Panel {
        Title(t(R.string.approvals_title))
        if (state.approvals.isEmpty()) {
            Body(t(R.string.approvals_empty))
            Body(t(R.string.approvals_v1))
        }
        val pc = state.target
        if (pc != null && state.isLinked(pc) && !state.allowed(pc, "approve")) Body(t(R.string.approvals_no_permission))
        for (a in state.approvals) {
            val left = ((a.deadline - now) / 1000).coerceAtLeast(0)
            val inTime = a.state == ApprovalBook.State.WAITING && left > 0
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Palette.PanelHigh).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(a.question.ifEmpty { "…" }, color = Palette.Text)
                Text(state.pcs.firstOrNull { it.id == a.target }?.label ?: a.target, color = Palette.Muted, fontSize = 12.sp)
                when (a.state) {
                    ApprovalBook.State.WAITING -> if (left > 0) Body(t(R.string.approval_left, left.toInt()), Palette.Amber) else Body(t(R.string.approval_expired))
                    ApprovalBook.State.SENDING -> Body(t(R.string.approval_sending))
                    ApprovalBook.State.APPROVED -> Body(t(R.string.approval_approved), Palette.Good)
                    ApprovalBook.State.DENIED -> Body(t(R.string.approval_denied), Palette.Good)
                    ApprovalBook.State.REFUSED -> Body(t(R.string.approval_refused, a.code ?: ""), Palette.Amber)
                    ApprovalBook.State.EXPIRED -> Body(t(R.string.approval_expired))
                }
                if (inTime) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        GlowButton(t(R.string.approve)) { link.answer(a.id, true) }
                        QuietButton(t(R.string.deny), color = Palette.Danger) { link.answer(a.id, false) }
                    }
                }
            }
        }
    }
}

// ── Files: a photo for Jarvis, on the live call ───────────────────────────────────────────────

@Composable
fun FilesTab(state: CompanionState, actions: Actions, preparing: Boolean) {
    val call = state.call
    val may = state.allowed(call?.pc ?: state.target, "send_photo")
    val busy = preparing || state.photo?.state == com.jarvis.companion.core.PhotoView.State.SENDING || state.photo?.state == com.jarvis.companion.core.PhotoView.State.WAITING
    Panel {
        Title(t(R.string.files_title))
        Body(t(R.string.files_text))
        when {
            call == null -> Body(t(R.string.files_needs_call), Palette.Amber)
            !may -> Body(t(R.string.files_needs_permission), Palette.Amber)
        }
        GlowButton(t(R.string.files_pick), enabled = call != null && may && !busy) { actions.pickPhoto() }
        if (preparing) Body(t(R.string.photo_preparing))
        NoteLine(photoText(state.photo), good = state.photo?.state == com.jarvis.companion.core.PhotoView.State.DONE)
        Body(t(R.string.files_other))
    }
}

// ── Device: this phone, its key, the PCs it is linked to, disconnect and sign-out ─────────────

@Composable
fun DeviceTab(state: CompanionState, account: AccountView, link: RemoteLink, actions: Actions, keyLocation: String) {
    Panel {
        Title(t(R.string.device_title))
        Row2(t(R.string.device_account), account.email)
        Row2(t(R.string.device_server), account.server?.serverHost ?: "—")
        Row2(t(R.string.device_page), account.server?.pageHost ?: t(R.string.device_page_typed))
        Row2(t(R.string.device_id), state.deviceId?.let { it.take(6) + "…" + it.takeLast(4) } ?: "—")
        Row2(
            t(R.string.device_key),
            when (keyLocation) {
                "strongbox" -> t(R.string.key_strongbox)
                "tee" -> t(R.string.key_tee)
                "software" -> t(R.string.key_software)
                "none" -> t(R.string.key_none)
                else -> t(R.string.key_unknown)
            },
        )
        Row2(t(R.string.device_protocol), "v" + DeviceProtocol.VERSION)
        Row2(t(R.string.device_channel), channelText(state.channel) + if (state.channelDetail.isNotEmpty()) " (${state.channelDetail})" else "")
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (state.stopped) GlowButton(t(R.string.reconnect)) { actions.reconnect() } else QuietButton(t(R.string.disconnect)) { link.stop(emergency = false) }
            QuietButton(t(R.string.sign_out), color = Palette.Danger) { actions.signOut() }
        }
    }
    Panel {
        Title(t(R.string.pcs_title))
        val ids = (state.pcs.map { it.id } + state.linked.keys).distinct()
        if (ids.isEmpty()) Body(t(R.string.pc_none))
        for (id in ids) {
            val pc = state.pcs.firstOrNull { it.id == id }
            val linked = state.isLinked(id)
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Palette.PanelHigh).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Dot(pc != null)
                    Text(pc?.label ?: id, color = Palette.Text, fontWeight = FontWeight.SemiBold)
                }
                Body((if (pc != null) t(R.string.pc_online) else t(R.string.pc_offline)) + " · " + (if (linked) t(R.string.pc_linked) else t(R.string.pc_not_linked)))
                if (linked) {
                    val perms = (state.sessions[id]?.permissions ?: state.linked[id]).orEmpty()
                    Body(t(R.string.pc_permissions, perms.map { permissionText(it) }.joinToString(", ").ifEmpty { "—" }))
                    state.sessions[id]?.let { s -> Body(t(R.string.pc_session, DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(s.expiresAt)))) }
                    QuietButton(t(R.string.pc_forget)) { link.forgetPc(id) }
                    Body(t(R.string.pc_forget_hint))
                }
            }
        }
    }
}

@Composable
private fun Row2(label: String, value: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(label, color = Palette.Muted, fontSize = 13.sp, modifier = Modifier.weight(0.4f))
        Text(value, color = Palette.Text, fontSize = 13.sp, fontFamily = if (label == t(R.string.device_id)) FontFamily.Monospace else FontFamily.Default, modifier = Modifier.weight(0.6f))
    }
}
