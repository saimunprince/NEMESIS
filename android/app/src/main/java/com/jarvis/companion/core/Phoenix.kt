package com.jarvis.companion.core

import com.jarvis.companion.protocol.Json
import com.jarvis.companion.protocol.obj
import com.jarvis.companion.protocol.str

/**
 * The messages of Supabase Realtime (Phoenix channels, serializer 1.0.0: one JSON object per
 * WebSocket text frame, `{ topic, event, payload, ref, join_ref }`), as supabase-js writes them
 * for a private channel with broadcast and presence. Pure: the socket is in RealtimeChannel.
 */
object Phoenix {
    const val HEARTBEAT_TOPIC = "phoenix"

    /** Supabase user ids are UUIDs; anything else is not put into a topic name. */
    private val USER_ID = Regex("^[0-9a-fA-F-]{8,64}$")

    fun topic(userId: String): String {
        require(USER_ID.matches(userId)) { "bad user id" }
        return "realtime:remote-$userId"
    }

    private fun frame(topic: String, event: String, payload: Map<String, Any?>, ref: String?, joinRef: String?): String =
        Json.canonical(
            linkedMapOf(
                "topic" to topic,
                "event" to event,
                "payload" to payload,
                "ref" to ref,
                "join_ref" to joinRef,
            ),
        )

    /** Joins the channel: private (the server checks the token against the channel's rules), broadcast without echo, presence under [presenceKey]. */
    fun join(topic: String, ref: String, accessToken: String, presenceKey: String = "phone"): String = frame(
        topic, "phx_join",
        mapOf(
            "config" to mapOf(
                "broadcast" to mapOf("ack" to false, "self" to false),
                "presence" to mapOf("key" to presenceKey, "enabled" to true),
                "postgres_changes" to emptyList<Any>(),
                "private" to true,
            ),
            "access_token" to accessToken,
        ),
        ref, ref,
    )

    fun heartbeat(ref: String): String = frame(HEARTBEAT_TOPIC, "heartbeat", emptyMap(), ref, null)

    fun broadcast(topic: String, joinRef: String, ref: String, event: String, payload: Map<String, Any?>): String =
        frame(topic, "broadcast", mapOf("type" to "broadcast", "event" to event, "payload" to payload), ref, joinRef)

    fun track(topic: String, joinRef: String, ref: String, meta: Map<String, Any?>): String =
        frame(topic, "presence", mapOf("type" to "presence", "event" to "track", "payload" to meta), ref, joinRef)

    fun accessToken(topic: String, joinRef: String, ref: String, token: String): String =
        frame(topic, "access_token", mapOf("access_token" to token), ref, joinRef)

    fun leave(topic: String, joinRef: String, ref: String): String = frame(topic, "phx_leave", emptyMap(), ref, joinRef)

    data class Message(val topic: String, val event: String, val payload: Map<String, Any?>, val ref: String?, val joinRef: String?)

    /** One frame from the server, or null when it is not one. */
    fun decode(text: String): Message? {
        val m = Json.parseOrNull(text).obj() ?: return null
        val topic = m.str("topic") ?: return null
        val event = m.str("event") ?: return null
        val payload = m["payload"].obj() ?: emptyMap()
        return Message(topic, event, payload, m["ref"]?.toString(), m["join_ref"]?.toString())
    }

    /** A phx_reply's status ("ok", "error"), or null for any other message. */
    fun replyStatus(m: Message): String? = if (m.event == "phx_reply") m.payload.str("status") else null
}

/**
 * Who is on the channel: presence_state (everything) and presence_diff (joins and leaves), kept
 * by key, each entry by its phx_ref, as supabase-js's presenceState() reports it.
 */
class PresenceSet {
    private val byKey = LinkedHashMap<String, LinkedHashMap<String, Map<String, Any?>>>()

    fun sync(state: Map<String, Any?>) {
        byKey.clear()
        add(state)
    }

    fun diff(joins: Map<String, Any?>, leaves: Map<String, Any?>) {
        add(joins)
        for ((key, value) in leaves) {
            val metas = (value.obj()?.get("metas") as? List<*>) ?: continue
            val known = byKey[key] ?: continue
            for (meta in metas) meta.obj()?.str("phx_ref")?.let(known::remove)
            if (known.isEmpty()) byKey.remove(key)
        }
    }

    private fun add(state: Map<String, Any?>) {
        for ((key, value) in state) {
            val metas = (value.obj()?.get("metas") as? List<*>) ?: continue
            val known = byKey.getOrPut(key) { LinkedHashMap() }
            for (meta in metas) {
                val entry = meta.obj() ?: continue
                val ref = entry.str("phx_ref") ?: continue
                known[ref] = entry
            }
            if (known.isEmpty()) byKey.remove(key)
        }
    }

    fun clear() = byKey.clear()

    fun entries(): Map<String, List<Map<String, Any?>>> = byKey.mapValues { it.value.values.toList() }
}
