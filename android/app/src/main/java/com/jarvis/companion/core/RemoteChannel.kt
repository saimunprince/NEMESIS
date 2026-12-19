package com.jarvis.companion.core

/** Where the account's private channel stands. */
enum class ChannelStatus { CLOSED, CONNECTING, OPEN, FAILED }

/**
 * The account's private realtime channel "remote-<user id>" (docs/DEVICE_PROTOCOL.md section 1),
 * the same one the phone page (phone/app.js) and the PC use: broadcast messages both ways, and
 * presence (the PC announces itself under the key "desktop", this phone under "phone").
 *
 * The real one is [com.jarvis.companion.net.RealtimeChannel] (Supabase Realtime over a WebSocket);
 * tests use a fake. Every listener call arrives on the controller's thread.
 */
interface RemoteChannel {
    fun open(listener: Listener)

    /** Sends one broadcast message. False when the channel is not open (nothing was sent). */
    fun send(event: String, payload: Map<String, Any?>): Boolean

    /** A refreshed sign-in token for the open channel. */
    fun updateToken(accessToken: String)

    fun close()

    interface Listener {
        fun onStatus(status: ChannelStatus, detail: String)

        fun onBroadcast(event: String, payload: Map<String, Any?>)

        /** Every presence entry on the channel now, by key ("desktop", "phone"). */
        fun onPresence(entries: Map<String, List<Map<String, Any?>>>)
    }
}
