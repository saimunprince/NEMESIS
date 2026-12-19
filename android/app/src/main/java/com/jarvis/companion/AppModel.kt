package com.jarvis.companion

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.jarvis.companion.core.Cancel
import com.jarvis.companion.core.RemoteLink
import com.jarvis.companion.core.Flags
import com.jarvis.companion.core.LinkConfig
import com.jarvis.companion.core.ServerConfig
import com.jarvis.companion.device.KeystoreIdentity
import com.jarvis.companion.device.MainScheduler
import com.jarvis.companion.device.PrefsStore
import com.jarvis.companion.device.SecretBox
import com.jarvis.companion.device.WebRtcCall
import com.jarvis.companion.net.AccountApi
import com.jarvis.companion.net.AuthResult
import com.jarvis.companion.net.ConfigFetch
import com.jarvis.companion.net.RealtimeChannel
import com.jarvis.companion.net.Tokens
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant

/** What the sign-in part of the screen shows. */
data class AccountView(
    val server: ServerConfig? = null,
    val signedIn: Boolean = false,
    /**
     * The user confirmed that [server] is their account server (it was typed by hand, or the user
     * said yes to its host on the sign-in screen). The password field shows only after this.
     */
    val serverConfirmed: Boolean = false,
    val email: String = "",
    val busy: Boolean = false,
    /** A code the screen turns into words (setup_*, signin_*, signed_out_*). */
    val note: String? = null,
)

/**
 * Holds the app's parts for as long as the app runs (it outlives screen rotation): the account
 * server's settings, the sign-in, the account channel and the [RemoteLink] controller.
 *
 * The sign-in follows the phone page's rules: it lasts at most [SESSION_MAX_DAYS] days on this
 * phone, a sign-in the server no longer accepts signs the app out and says so, and no Jarvis
 * screen shows before sign-in.
 */
class AppModel(app: Application) : AndroidViewModel(app) {
    private val prefs = PrefsStore(app)
    val identity = KeystoreIdentity(prefs)
    private val secrets = SecretBox()
    private val scheduler = MainScheduler()
    val link = RemoteLink(prefs, identity, scheduler, { WebRtcCall(app) }, Flags(typedChat = BuildConfig.TYPED_CHAT))

    private val _account = MutableStateFlow(AccountView())
    val account: StateFlow<AccountView> = _account

    private var tokens: Tokens? = null
    private var refreshTimer: Cancel? = null
    private var iceServers: List<Map<String, Any?>> = emptyList()

    init {
        val server = ServerConfig.fromJson(prefs.get(SERVER_KEY))
        _account.value = AccountView(server = server, serverConfirmed = server != null && prefs.get(SERVER_OK_KEY) == "1")
        resume()
    }

    // ── the account server (from the PC's phone link, or typed) ─────────────────────────────

    fun useLink(link: String) {
        if (_account.value.busy) return
        _account.value = _account.value.copy(busy = true, note = null)
        viewModelScope.launch {
            val result = withContext(Dispatchers.IO) { ConfigFetch.fetch(link) }
            when (result) {
                // From a scanned or typed page: the user confirms the server's host before signing in.
                is ConfigFetch.Result.Ok -> saveServer(result.config, confirmed = false)
                is ConfigFetch.Result.Failed -> _account.value = _account.value.copy(busy = false, note = "setup_" + result.code)
            }
        }
    }

    fun useManual(server: String, key: String) {
        val cfg = LinkConfig.manual(server, key) ?: run {
            _account.value = _account.value.copy(note = "setup_manual_bad")
            return
        }
        // Typed by the user: that is the confirmation.
        saveServer(cfg, confirmed = true)
    }

    private fun saveServer(cfg: ServerConfig, confirmed: Boolean) {
        prefs.put(SERVER_KEY, cfg.toJson())
        prefs.put(SERVER_OK_KEY, if (confirmed) "1" else null)
        _account.value = AccountView(server = cfg, serverConfirmed = confirmed, note = "setup_done")
    }

    /** The user said the shown account server is theirs: the sign-in fields open. */
    fun confirmServer() {
        if (_account.value.server == null) return
        prefs.put(SERVER_OK_KEY, "1")
        _account.value = _account.value.copy(serverConfirmed = true, note = null)
    }

    /** Back to the link step (only while signed out). */
    fun changeServer() {
        if (_account.value.signedIn) return
        prefs.put(SERVER_KEY, null)
        prefs.put(SERVER_OK_KEY, null)
        _account.value = AccountView()
    }

    // ── sign-in ──────────────────────────────────────────────────────────────────────────────

    fun signIn(email: String, password: String) {
        val server = _account.value.server ?: return
        if (_account.value.busy) return
        // No password goes to a server the user has not confirmed.
        if (!_account.value.serverConfirmed) return
        _account.value = _account.value.copy(busy = true, note = null)
        viewModelScope.launch {
            val result = withContext(Dispatchers.IO) { AccountApi(server).password(email, password) }
            when (result) {
                is AuthResult.Ok -> {
                    prefs.put(SIGNED_IN_AT, System.currentTimeMillis().toString())
                    signedIn(result.tokens)
                }
                is AuthResult.Failed -> _account.value = _account.value.copy(busy = false, note = "signin_" + result.code)
            }
        }
    }

    /** The user tapped Sign out: the channel is left, the sign-in ends here and on the server. */
    fun signOut() {
        val server = _account.value.server
        val access = tokens?.access
        endSignIn(null)
        if (server != null && access != null) viewModelScope.launch(Dispatchers.IO) { AccountApi(server).signOut(access) }
    }

    private fun endSignIn(reason: String?) {
        refreshTimer?.cancel()
        tokens = null
        link.signedOut()
        prefs.put(REFRESH_KEY, null)
        prefs.put(SIGNED_IN_AT, null)
        prefs.put(USER_KEY, null)
        _account.value = AccountView(server = _account.value.server, serverConfirmed = _account.value.serverConfirmed, note = reason)
    }

    /** At start: a saved sign-in is refreshed (and checked) before any Jarvis screen shows. */
    private fun resume() {
        val server = _account.value.server ?: return
        val refresh = secrets.open(prefs.get(REFRESH_KEY)) ?: return
        val at = prefs.get(SIGNED_IN_AT)?.toLongOrNull() ?: 0L
        if (at <= 0 || System.currentTimeMillis() - at > SESSION_MAX_DAYS * 86_400_000L) return endSignIn("signed_out_expired")
        _account.value = _account.value.copy(busy = true, email = prefs.get(EMAIL_KEY) ?: "")
        refreshNow(server, refresh)
    }

    private fun refreshNow(server: ServerConfig, refresh: String) {
        viewModelScope.launch {
            when (val result = withContext(Dispatchers.IO) { AccountApi(server).refresh(refresh) }) {
                is AuthResult.Ok -> signedIn(result.tokens)
                is AuthResult.Failed -> if (result.code == "rejected") {
                    endSignIn("signed_out_rejected")
                } else {
                    // Offline or the server is busy: not a "no". Try again soon (first value).
                    _account.value = _account.value.copy(busy = false, note = "signin_" + result.code)
                    refreshTimer?.cancel()
                    refreshTimer = scheduler.after(RETRY_MS) { refreshNow(server, refresh) }
                }
            }
        }
    }

    private fun signedIn(t: Tokens) {
        val server = _account.value.server ?: return
        val first = tokens == null || tokens?.userId != t.userId
        tokens = t
        prefs.put(REFRESH_KEY, secrets.seal(t.refresh))
        prefs.put(EMAIL_KEY, t.email)
        prefs.put(USER_KEY, t.userId)
        _account.value = AccountView(server = server, signedIn = true, serverConfirmed = true, email = t.email)
        // After a Stop the channel stays closed until the user taps Reconnect, even when the
        // sign-in is refreshed meanwhile.
        if (first) {
            // Linked PCs belong to one account: another account's are forgotten first.
            link.useAccount(t.userId)
            connect(server, t)
        } else {
            link.updateToken(t.access)
        }
        refreshTimer?.cancel()
        val wait = (t.expiresAt - System.currentTimeMillis() - REFRESH_EARLY_MS).coerceAtLeast(RETRY_MS)
        refreshTimer = scheduler.after(wait) { refreshNow(server, t.refresh) }
        viewModelScope.launch { iceServers = withContext(Dispatchers.IO) { ConfigFetch.iceServers(server) } }
    }

    private fun connect(server: ServerConfig, t: Tokens) {
        val meta = { mapOf<String, Any?>("role" to "phone", "online_at" to Instant.now().toString(), "label" to "Android · ${Build.MODEL.take(30)}") }
        link.start(RealtimeChannel(server, t.userId, t.access, scheduler, meta))
    }

    /** After a stop or a disconnect: join the channel again. */
    fun reconnect() {
        val server = _account.value.server ?: return
        val t = tokens ?: return
        connect(server, t)
    }

    /** The Play services scanner did not open (no Play services, or the user backed out). */
    fun scanFailed() {
        _account.value = _account.value.copy(note = "setup_scan_failed")
    }

    fun iceServers(): List<Map<String, Any?>> = iceServers.ifEmpty {
        listOf(mapOf("urls" to listOf("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302")))
    }

    /** The name the PC shows for this phone while linking. */
    fun phoneName(): String {
        val model = listOf(Build.MANUFACTURER, Build.MODEL).filter { it.isNotBlank() }.distinct().joinToString(" ").take(40)
        return if (model.isBlank()) "Android phone" else "$model · Android app"
    }

    override fun onCleared() {
        refreshTimer?.cancel()
        link.stop(emergency = false)
    }

    companion object {
        const val SERVER_KEY = "server.config"
        const val SERVER_OK_KEY = "server.confirmed"
        const val REFRESH_KEY = "auth.refresh.sealed"
        const val EMAIL_KEY = "auth.email"
        const val USER_KEY = "auth.user"
        const val SIGNED_IN_AT = "auth.signed-in-at"

        /** The phone page's limit. */
        const val SESSION_MAX_DAYS = 30

        // First values, not measured.
        const val RETRY_MS = 15_000L
        const val REFRESH_EARLY_MS = 60_000L
    }
}
