package com.jarvis.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.jarvis.companion.AccountView
import com.jarvis.companion.R
import com.jarvis.companion.core.LinkConfig

/** Step 1: where the owner's account server is (from the PC's phone link, or typed). */
@Composable
fun SetupScreen(account: AccountView, onLink: (String) -> Unit, onManual: (String, String) -> Unit, onScan: ((String) -> Unit) -> Unit) {
    var link by rememberSaveable { mutableStateOf("") }
    var manual by rememberSaveable { mutableStateOf(false) }
    var server by rememberSaveable { mutableStateOf("") }
    var key by rememberSaveable { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Orb(phase = "off", level = 0f, modifier = Modifier.size(180.dp))
        Panel {
            Title(t(R.string.setup_title))
            Body(t(R.string.setup_text))
            Field(link, { link = it }, t(R.string.setup_link), keyboard = KeyboardType.Uri)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                QuietButton(t(R.string.setup_scan), enabled = !account.busy) { onScan { scanned -> link = scanned; onLink(scanned) } }
                GlowButton(t(R.string.setup_continue), enabled = !account.busy && link.isNotBlank()) { onLink(link) }
            }
            if (account.busy) Body(t(R.string.setup_busy))
            NoteLine(setupText(account.note))
        }
        Panel {
            QuietButton(t(R.string.setup_manual)) { manual = !manual }
            if (manual) {
                Body(t(R.string.setup_manual_text))
                Field(server, { server = it }, t(R.string.setup_server), keyboard = KeyboardType.Uri)
                Field(key, { key = it }, t(R.string.setup_key))
                GlowButton(t(R.string.setup_use), enabled = server.isNotBlank() && key.isNotBlank()) { onManual(server, key) }
            }
        }
    }
}

/**
 * Step 2: the same account as Jarvis on the PC. No Jarvis screen shows before this.
 *
 * The account server's host (where the password goes) and the page it came from are always
 * shown. A server read from a scanned or typed page must be confirmed before the password field
 * shows, so a look-alike link cannot collect the password without the user seeing where it goes.
 */
@Composable
fun SignInScreen(account: AccountView, onSignIn: (String, String) -> Unit, onConfirmServer: () -> Unit, onChangeServer: () -> Unit) {
    var email by rememberSaveable { mutableStateOf(account.email) }
    // Not saveable: a password is never written into the saved screen state.
    var password by remember { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Orb(phase = "off", level = 0f, modifier = Modifier.size(180.dp))
        Panel {
            Title(t(R.string.signin_title))
            val server = account.server
            if (server != null) {
                Body(t(R.string.signin_server_is, server.serverHost), Palette.Text)
                Body(server.pageHost?.let { t(R.string.signin_page_is, it) } ?: t(R.string.signin_server_typed))
                if (LinkConfig.serverLooksOdd(server)) NoteLine(t(R.string.signin_server_odd))
            }
            if (!account.serverConfirmed) {
                Body(t(R.string.signin_confirm_text))
                GlowButton(t(R.string.signin_confirm_yes), enabled = server != null) { onConfirmServer() }
            } else {
                Body(t(R.string.signin_text))
                Field(email, { email = it }, t(R.string.signin_email), keyboard = KeyboardType.Email)
                Field(password, { password = it }, t(R.string.signin_password), secret = true)
                GlowButton(t(R.string.signin_go), enabled = !account.busy && email.isNotBlank() && password.isNotEmpty()) {
                    onSignIn(email, password)
                    password = ""
                }
                if (account.busy) Body(t(R.string.signin_busy))
                NoteLine(setupText(account.note), good = account.note == "setup_done")
                Spacer(Modifier.height(4.dp))
                Body(t(R.string.signin_google_missing))
            }
            QuietButton(t(R.string.signin_change_server), enabled = !account.busy) { onChangeServer() }
        }
    }
}
