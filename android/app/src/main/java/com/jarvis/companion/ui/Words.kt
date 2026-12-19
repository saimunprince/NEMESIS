package com.jarvis.companion.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.res.stringResource
import com.jarvis.companion.R
import com.jarvis.companion.core.Note
import com.jarvis.companion.core.PhotoView

/**
 * The words for codes the logic uses. The texts are written with the factory name "Jarvis"; the
 * PC may announce another name (presence `app`), which is then shown instead, as the phone page does.
 */
class Words(private val appName: String?) {
    fun named(text: String): String = if (appName == null || appName == "Jarvis") text else text.replace(Regex("\\bJarvis\\b"), appName)
}

val LocalWords = staticCompositionLocalOf { Words(null) }

/** A string from the app's table, with the PC's name for the assistant in place of "Jarvis". */
@Composable
fun t(id: Int, vararg args: Any): String = LocalWords.current.named(stringResource(id, *args))

@Composable
fun noteText(note: Note?): String? {
    note ?: return null
    // The PC's own words for why it ended the call ("link_refused" carries the PC's code there instead).
    if (note.code != "link_refused") note.detail?.let { return it }
    return when (note.code) {
        "linked" -> t(R.string.linked)
        "link_no_answer" -> t(R.string.link_no_answer)
        "link_code_timeout" -> t(R.string.link_code_timeout)
        "no_key" -> t(R.string.no_key)
        "not_linked", "unknown_device", "bad_signature" -> t(R.string.note_not_linked)
        "revoked" -> t(R.string.note_revoked)
        "not_permitted" -> t(R.string.note_not_permitted)
        "stale" -> t(R.string.note_stale)
        "no_answer" -> t(R.string.note_no_answer)
        "locked" -> t(R.string.note_locked)
        "network" -> t(R.string.note_network)
        "timeout" -> t(R.string.note_timeout)
        "replaced" -> t(R.string.note_replaced)
        "ended" -> t(R.string.note_ended)
        "no_beta" -> t(R.string.note_no_beta)
        "not_enrolled" -> t(R.string.note_not_enrolled)
        "no_channel" -> t(R.string.note_no_channel)
        "no_pc" -> t(R.string.note_no_pc)
        "no_audio" -> t(R.string.note_no_audio)
        "busy_in_call" -> t(R.string.busy_in_call)
        "call_unavailable" -> t(R.string.talk_unavailable)
        "approve_too_late" -> t(R.string.approve_too_late)
        "typed_chat_off" -> t(R.string.note_typed_chat_off)
        "text_too_long" -> t(R.string.note_text_too_long)
        "photo_needs_call" -> t(R.string.files_needs_call)
        "photo_not_permitted" -> t(R.string.files_needs_permission)
        "photo_busy" -> t(R.string.photo_busy)
        "photo_not_ready" -> t(R.string.photo_not_ready)
        "photo_too_large" -> t(R.string.photo_too_large)
        "photo_failed" -> t(R.string.photo_failed)
        "photo_unreadable" -> t(R.string.photo_unreadable)
        "mic_needed" -> t(R.string.mic_needed)
        "stopped", "disconnected" -> null // the stopped panel says it
        "link_refused" -> when (note.detail) {
            "rejected" -> t(R.string.link_refused_rejected)
            "locked" -> t(R.string.link_refused_locked)
            "signed_out" -> t(R.string.link_refused_signed_out)
            "secure_storage_unprotected" -> t(R.string.link_refused_secure_storage_unprotected)
            "expired" -> t(R.string.link_refused_expired)
            else -> t(R.string.link_refused_other, note.detail ?: "")
        }
        else -> t(R.string.note_other, note.code)
    }
}

@Composable
fun photoText(p: PhotoView?): String? = when (p?.state) {
    null -> null
    PhotoView.State.SENDING -> t(R.string.photo_sending)
    PhotoView.State.WAITING -> t(R.string.photo_waiting)
    PhotoView.State.DONE -> t(R.string.photo_done)
    PhotoView.State.FAILED -> when (p.reason) {
        "busy" -> t(R.string.photo_busy)
        "bad_image" -> t(R.string.photo_bad_image)
        "too_large" -> t(R.string.photo_too_large)
        "timeout" -> t(R.string.photo_timeout)
        "no_voice" -> t(R.string.photo_no_voice)
        "not_permitted" -> t(R.string.files_needs_permission)
        else -> t(R.string.photo_failed)
    }
}

@Composable
fun phaseText(phase: String): String = when (phase) {
    "connecting" -> t(R.string.phase_connecting)
    "listening" -> t(R.string.phase_listening)
    "thinking" -> t(R.string.phase_thinking)
    "speaking" -> t(R.string.phase_speaking)
    "working" -> t(R.string.phase_working)
    else -> t(R.string.phase_idle)
}

@Composable
fun permissionText(p: String): String = when (p) {
    "talk" -> t(R.string.perm_talk)
    "progress" -> t(R.string.perm_progress)
    "send_photo" -> t(R.string.perm_send_photo)
    "approve" -> t(R.string.perm_approve)
    "settings" -> t(R.string.perm_settings)
    "computer" -> t(R.string.perm_computer)
    else -> p
}

@Composable
fun setupText(code: String?): String? = when (code) {
    null -> null
    "setup_done" -> t(R.string.setup_done)
    "setup_empty" -> t(R.string.setup_empty)
    "setup_not_a_link" -> t(R.string.setup_not_a_link)
    "setup_not_https" -> t(R.string.setup_not_https)
    "setup_untrusted_certificate" -> t(R.string.setup_untrusted_certificate)
    "setup_untrusted_certificate_wifi" -> t(R.string.setup_untrusted_certificate_wifi)
    "setup_offline" -> t(R.string.setup_offline)
    "setup_not_found" -> t(R.string.setup_not_found)
    "setup_not_set_up" -> t(R.string.setup_not_set_up)
    "setup_manual_bad" -> t(R.string.setup_manual_bad)
    "setup_scan_failed" -> t(R.string.setup_scan_failed)
    "signin_invalid_credentials" -> t(R.string.signin_invalid_credentials)
    "signin_email_not_confirmed" -> t(R.string.signin_email_not_confirmed)
    "signin_rejected" -> t(R.string.signin_rejected)
    "signin_offline" -> t(R.string.signin_offline)
    "signin_server" -> t(R.string.signin_server)
    "signin_bad_reply" -> t(R.string.signin_bad_reply)
    "signin_untrusted_certificate" -> t(R.string.signin_untrusted_certificate)
    "signed_out_expired" -> t(R.string.signed_out_expired)
    "signed_out_rejected" -> t(R.string.signed_out_rejected)
    else -> t(R.string.note_other, code)
}
