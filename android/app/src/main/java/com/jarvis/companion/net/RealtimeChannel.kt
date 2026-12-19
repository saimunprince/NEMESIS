package com.jarvis.companion.net

import com.jarvis.companion.core.Cancel
import com.jarvis.companion.core.ChannelStatus
import com.jarvis.companion.core.Phoenix
import com.jarvis.companion.core.PresenceSet
import com.jarvis.companion.core.RemoteChannel
import com.jarvis.companion.core.Scheduler
import com.jarvis.companion.core.ServerConfig
import com.jarvis.companion.protocol.obj
import com.jarvis.companion.protocol.str
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.URLEncoder

/**
 * The account's private channel over Supabase Realtime (a WebSocket, Phoenix channel protocol),
 * as supabase-js opens it for the phone page: `remote-<user id>`, private (the server checks the
 * signed-in user against the channel's access rules), broadcast without echo, presence "phone".
 *
 * Everything runs on the [scheduler]'s thread: socket callbacks are moved there first. Not tested
 * against the live server from this PC (no phone, and the owner's project is not used in tests):
 * the frames are unit-tested in WireTest, the socket handling only compiles.
 */
class RealtimeChannel(
    private val config: ServerConfig,
    userId: String,
    private var token: String,
    private val scheduler: Scheduler,
    private val presenceMeta: () -> Map<String, Any?>,
    private val http: OkHttpClient = Http.client,
) : RemoteChannel {
    private val topic = Phoenix.topic(userId)
    private var listener: RemoteChannel.Listener? = null
    private var socket: WebSocket? = null
    private var generation = 0
    private var ref = 0
    private var joinRef: String? = null
    private var joined = false
    private var closed = false
    private var heartbeatRef: String? = null
    private var heartbeat: Cancel? = null
    private var retry: Cancel? = null
    private var attempts = 0
    private val presence = PresenceSet()

    private fun nextRef(): String = (++ref).toString()

    override fun open(listener: RemoteChannel.Listener) {
        this.listener = listener
        closed = false
        connect()
    }

    private fun connect() {
        if (closed) return
        val gen = ++generation
        joined = false
        joinRef = null
        status(ChannelStatus.CONNECTING, "")
        val host = config.supabaseUrl.replaceFirst("https://", "wss://")
        val url = "$host/realtime/v1/websocket?apikey=${URLEncoder.encode(config.publishableKey, "UTF-8")}&vsn=1.0.0"
        socket = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = scheduler.post { if (gen == generation) onOpened(webSocket) }
            override fun onMessage(webSocket: WebSocket, text: String) = scheduler.post { if (gen == generation) onText(text) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = scheduler.post { if (gen == generation) lost("closed") }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = scheduler.post {
                if (gen == generation) lost(if (t is javax.net.ssl.SSLException) "untrusted_certificate" else "offline")
            }
        })
    }

    private fun onOpened(ws: WebSocket) {
        val r = nextRef()
        joinRef = r
        ws.send(Phoenix.join(topic, r, token))
        beat()
    }

    private fun beat() {
        heartbeat?.cancel()
        heartbeat = scheduler.after(HEARTBEAT_MS) {
            val ws = socket ?: return@after
            // The last heartbeat was never answered: the connection is dead even if the socket is not.
            if (heartbeatRef != null) return@after lost("timeout")
            val r = nextRef()
            heartbeatRef = r
            ws.send(Phoenix.heartbeat(r))
            beat()
        }
    }

    private fun onText(text: String) {
        val m = Phoenix.decode(text) ?: return
        if (m.topic == Phoenix.HEARTBEAT_TOPIC) {
            if (m.ref == heartbeatRef) heartbeatRef = null
            return
        }
        if (m.topic != topic) return
        when (m.event) {
            "phx_reply" -> if (m.ref != null && m.ref == joinRef) {
                if (Phoenix.replyStatus(m) == "ok") {
                    joined = true
                    attempts = 0
                    status(ChannelStatus.OPEN, "")
                    socket?.send(Phoenix.track(topic, joinRef!!, nextRef(), presenceMeta()))
                } else {
                    val why = m.payload["response"].obj()?.str("reason") ?: "join_refused"
                    lost(why.take(120))
                }
            }
            "broadcast" -> {
                val event = m.payload.str("event") ?: return
                val payload = m.payload["payload"].obj() ?: return
                listener?.onBroadcast(event, payload)
            }
            "presence_state" -> {
                presence.sync(m.payload)
                listener?.onPresence(presence.entries())
            }
            "presence_diff" -> {
                presence.diff(m.payload["joins"].obj() ?: emptyMap(), m.payload["leaves"].obj() ?: emptyMap())
                listener?.onPresence(presence.entries())
            }
            "phx_error", "phx_close" -> lost(m.event)
            "system" -> if (m.payload.str("status") == "error") listener?.onStatus(ChannelStatus.OPEN.takeIf { joined } ?: ChannelStatus.CONNECTING, m.payload.str("message")?.take(120) ?: "")
        }
    }

    /** The socket went away: try again after a pause that grows (first values, not measured). */
    private fun lost(why: String) {
        heartbeat?.cancel()
        heartbeatRef = null
        joined = false
        socket?.cancel()
        socket = null
        generation++
        presence.clear()
        listener?.onPresence(emptyMap())
        if (closed) return
        status(ChannelStatus.FAILED, why)
        val wait = BACKOFF_MS[minOf(attempts, BACKOFF_MS.size - 1)]
        attempts++
        retry?.cancel()
        retry = scheduler.after(wait) { connect() }
    }

    private fun status(s: ChannelStatus, detail: String) {
        listener?.onStatus(s, detail)
    }

    override fun send(event: String, payload: Map<String, Any?>): Boolean {
        val ws = socket ?: return false
        val jr = joinRef ?: return false
        if (!joined || closed) return false
        return ws.send(Phoenix.broadcast(topic, jr, nextRef(), event, payload))
    }

    override fun updateToken(accessToken: String) {
        token = accessToken
        val jr = joinRef ?: return
        if (joined) socket?.send(Phoenix.accessToken(topic, jr, nextRef(), accessToken))
    }

    override fun close() {
        if (closed) return
        closed = true
        retry?.cancel()
        heartbeat?.cancel()
        val ws = socket
        val jr = joinRef
        if (ws != null && jr != null && joined) ws.send(Phoenix.leave(topic, jr, nextRef()))
        // A normal close sends what is queued (a last hang-up) first.
        ws?.close(1000, null)
        socket = null
        generation++
        joined = false
        presence.clear()
        status(ChannelStatus.CLOSED, "")
    }

    companion object {
        /** supabase-js's heartbeat interval. */
        const val HEARTBEAT_MS = 25_000L
        val BACKOFF_MS = longArrayOf(1_000, 2_000, 5_000, 10_000, 30_000)
    }
}
