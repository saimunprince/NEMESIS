package com.jarvis.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jarvis.companion.AccountView
import com.jarvis.companion.R
import com.jarvis.companion.core.ChannelStatus
import com.jarvis.companion.core.CompanionState
import com.jarvis.companion.core.RemoteLink

/** What only the activity can do: ask for a permission, open the system's photo picker. */
interface Actions {
    /** Asks for the microphone now (if needed), then calls. */
    fun call()

    fun pickPhoto()

    /** Starts or stops typing by voice (asks for the microphone first). */
    fun dictate()

    fun reconnect()

    fun signOut()
}

data class DictationView(val listening: Boolean = false, val text: String = "", val error: String? = null)

enum class Tab(val label: Int) { TALK(R.string.tab_talk), TASKS(R.string.tab_tasks), APPROVALS(R.string.tab_approvals), FILES(R.string.tab_files), DEVICE(R.string.tab_device) }

@Composable
fun MainScreen(
    state: CompanionState,
    account: AccountView,
    link: RemoteLink,
    actions: Actions,
    dictation: DictationView,
    onDraft: (String) -> Unit,
    keyLocation: String,
    preparingPhoto: Boolean,
    phoneName: String,
) {
    var tab by rememberSaveable { mutableStateOf(Tab.TALK) }
    CompositionLocalProvider(LocalWords provides Words(state.targetPc?.appName)) {
        Column(Modifier.fillMaxSize().background(Palette.Night).statusBarsPadding().navigationBarsPadding()) {
            TopBar(state, link, onStop = { link.stop(emergency = true) })
            Box(Modifier.weight(1f).fillMaxWidth()) {
                Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    if (state.stopped) StoppedPanel(state, actions)
                    NoteLine(noteText(state.note), good = state.note?.good == true)
                    if (!state.stopped) {
                        LinkPanel(state, link, phoneName)
                        when (tab) {
                            Tab.TALK -> TalkTab(state, link, actions, dictation, onDraft)
                            Tab.TASKS -> TasksTab(state)
                            Tab.APPROVALS -> ApprovalsTab(state, link)
                            Tab.FILES -> FilesTab(state, actions, preparingPhoto)
                            Tab.DEVICE -> {}
                        }
                    }
                    if (tab == Tab.DEVICE) DeviceTab(state, account, link, actions, keyLocation)
                }
            }
            TabBar(tab, state) { tab = it }
        }
    }
}

@Composable
private fun TopBar(state: CompanionState, link: RemoteLink, onStop: () -> Unit) {
    Column(Modifier.fillMaxWidth().background(Palette.Panel).padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f)) {
                Text(state.targetPc?.appName ?: t(R.string.app_name), color = Palette.Glow, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Dot(state.channel == ChannelStatus.OPEN, if (state.channel == ChannelStatus.FAILED) Palette.Amber else Palette.Good)
                    Text(channelText(state.channel), color = Palette.Muted, fontSize = 12.sp)
                }
            }
            // Always reachable, on every tab: stops everything this phone is doing.
            StopButton(t(R.string.stop), onClick = onStop)
        }
        if (!state.stopped) {
            if (state.pcs.isEmpty()) {
                Body(t(R.string.pc_none))
                if (state.channel == ChannelStatus.OPEN) Body(t(R.string.pc_none_hint))
            } else if (state.pcs.size == 1) {
                Body(state.pcs[0].label, Palette.Text)
            } else {
                Chooser(t(R.string.pc_choose), state.target, state.pcs.map { it.id to it.label }, enabled = state.call == null) { link.choosePc(it) }
            }
        }
    }
}

@Composable
fun channelText(s: ChannelStatus): String = when (s) {
    ChannelStatus.OPEN -> t(R.string.channel_open)
    ChannelStatus.CONNECTING -> t(R.string.channel_connecting)
    ChannelStatus.FAILED -> t(R.string.channel_failed)
    ChannelStatus.CLOSED -> t(R.string.channel_closed)
}

@Composable
private fun StoppedPanel(state: CompanionState, actions: Actions) {
    val emergency = state.note?.code == "stopped" || state.note == null
    Panel(accent = Palette.Danger) {
        Title(t(R.string.stopped_title))
        Body(if (emergency) t(R.string.stopped_text) else t(R.string.disconnected_text), Palette.Text)
        Body(t(R.string.stopped_pc))
        GlowButton(t(R.string.reconnect)) { actions.reconnect() }
    }
}

@Composable
private fun LinkPanel(state: CompanionState, link: RemoteLink, phoneName: String) {
    val pc = state.targetPc ?: return
    val linking = state.linking?.takeIf { it.pc == pc.id }
    if (linking == null && state.isLinked(pc.id)) return
    Panel(accent = Palette.Glow) {
        if (linking == null) {
            Title(t(R.string.link_title, pc.label))
            Body(t(R.string.link_text))
            GlowButton(t(R.string.link_start), enabled = state.channel == ChannelStatus.OPEN) { link.startLink(phoneName) }
        } else if (linking.code == null) {
            Title(t(R.string.link_waiting))
            QuietButton(t(R.string.link_cancel)) { link.cancelLink() }
        } else {
            Title(t(R.string.link_code_title))
            Text(linking.code.substring(0, 3) + " " + linking.code.substring(3), color = Palette.Glow, fontSize = 40.sp, fontWeight = FontWeight.Bold, letterSpacing = 4.sp)
            Body(t(R.string.link_code_text))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                GlowButton(t(R.string.link_check)) { link.checkLink() }
                QuietButton(t(R.string.link_cancel)) { link.cancelLink() }
            }
        }
    }
}

@Composable
private fun TabBar(current: Tab, state: CompanionState, onPick: (Tab) -> Unit) {
    val waiting = state.approvals.count { it.open }
    Row(Modifier.fillMaxWidth().background(Palette.Panel).padding(vertical = 6.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
        for (tab in Tab.entries) {
            val label = t(tab.label) + if (tab == Tab.APPROVALS && waiting > 0) " ($waiting)" else ""
            Text(
                label,
                color = if (tab == current) Palette.Glow else Palette.Muted,
                fontSize = 13.sp,
                fontWeight = if (tab == current) FontWeight.SemiBold else FontWeight.Normal,
                modifier = Modifier.clickable { onPick(tab) }.padding(horizontal = 8.dp, vertical = 10.dp),
            )
        }
    }
}
