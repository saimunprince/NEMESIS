package com.jarvis.companion.core

import com.jarvis.companion.protocol.Json
import com.jarvis.companion.protocol.obj
import com.jarvis.companion.protocol.str
import java.net.URI

/**
 * Where this app finds the owner's account server. Nothing is built into the app: the user scans
 * or types the PC's phone link (the address the PC shows as a QR code, Settings > Jarvis Remote),
 * and the app reads `config.json` next to that page, exactly as the phone page does. Or the user
 * types the account server's address and its publishable key by hand.
 *
 * The publishable key is the client key the phone page also gets; it is not a secret, but it is
 * the owner's, so it is never written into this app's source.
 */
data class ServerConfig(
    val supabaseUrl: String,
    val publishableKey: String,
    /** A TURN credentials link (Metered), when the owner set one: calls then work on mobile data. */
    val turnUrl: String? = null,
    /** Fixed ICE servers, when the owner set them instead of [turnUrl]. */
    val iceServers: List<Map<String, Any?>> = emptyList(),
    /**
     * The host (and port) of the page whose config.json this came from, as this app read it;
     * null when the user typed the server by hand. Never taken from config.json itself.
     */
    val pageHost: String? = null,
) {
    /** The account server's host (and port): where the email and password go. */
    val serverHost: String get() = supabaseUrl.removePrefix("https://")

    fun toJson(): String = Json.canonical(
        linkedMapOf(
            "supabaseUrl" to supabaseUrl,
            "publishableKey" to publishableKey,
            "turnUrl" to turnUrl,
            "iceServers" to iceServers,
            "pageHost" to pageHost,
        ),
    )

    companion object {
        /** The saved settings (this app's own prefs, so the page host is read back too). */
        fun fromJson(text: String?): ServerConfig? {
            val m = text?.let { Json.parseOrNull(it).obj() } ?: return null
            return LinkConfig.readConfig(m)?.copy(pageHost = LinkConfig.cleanHost(m.str("pageHost")))
        }
    }
}

object LinkConfig {
    private val KEY = Regex("^[A-Za-z0-9._-]{20,400}$")

    /**
     * The config.json address for a phone link the user scanned or typed, or null with the reason.
     * Only https: the page itself needs it for the microphone, and this app sends a sign-in over it.
     */
    fun configUrl(link: String): Result {
        val text = link.trim()
        if (text.isEmpty()) return Result.Bad("empty")
        val uri = try {
            URI(if (text.contains("://")) text else "https://$text")
        } catch (_: Exception) {
            return Result.Bad("not_a_link")
        }
        if (!uri.scheme.equals("https", ignoreCase = true)) return Result.Bad("not_https")
        val host = uri.host ?: return Result.Bad("not_a_link")
        if (uri.userInfo != null) return Result.Bad("not_a_link")
        val port = if (uri.port > 0) ":${uri.port}" else ""
        var path = uri.rawPath ?: ""
        // ".../index.html" and ".../" both mean the page's folder.
        path = path.substringBeforeLast('/', "")
        return Result.Ok("https://${host.lowercase()}$port$path/config.json", isPrivateAddress(host), host.lowercase() + port)
    }

    sealed class Result {
        /**
         * [privateAddress]: the PC's own Wi-Fi page, whose certificate the PC made itself.
         * [pageHost]: the page's host and port, shown to the user before any sign-in.
         */
        data class Ok(val url: String, val privateAddress: Boolean, val pageHost: String) : Result()

        data class Bad(val code: String) : Result()
    }

    /** 10/8, 172.16/12, 192.168/16: the PC's Wi-Fi page (phone-server.js). */
    fun isPrivateAddress(host: String): Boolean {
        val m = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$").find(host) ?: return false
        val (a, b) = m.destructured.let { listOf(it.component1().toInt(), it.component2().toInt()) }
        return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168)
    }

    /** A host[:port] as [configUrl] writes it, or null. */
    fun cleanHost(raw: String?): String? = raw?.takeIf { HOST.matches(it) }

    private val HOST = Regex("^[A-Za-z0-9.\\[\\]:-]{1,260}$")

    /**
     * True when the account server deserves a warning before the password is typed: it is not a
     * Supabase-hosted address (*.supabase.co) and not on the same host as the page the config
     * came from. A rule of thumb (first version), not a proof: a look-alike page can still name
     * its own *.supabase.co project, which is why the screen always shows the server's host and
     * asks the user to confirm it. Typed by hand ([ServerConfig.pageHost] null): no warning.
     */
    fun serverLooksOdd(cfg: ServerConfig): Boolean {
        val page = cfg.pageHost?.substringBefore(':') ?: return false
        val server = cfg.serverHost.substringBefore(':')
        if (server.endsWith(".supabase.co")) return false
        return server != page
    }

    /** The fields of a config.json the app uses, checked; null when it is not usable. */
    fun readConfig(m: Map<String, Any?>): ServerConfig? {
        val url = cleanServer(m.str("supabaseUrl")) ?: return null
        val key = m.str("publishableKey")?.trim()?.takeIf { KEY.matches(it) } ?: return null
        val turn = m.str("turnUrl")?.trim()?.takeIf { it.startsWith("https://") && it.length <= 500 }
        val ice = (m["iceServers"] as? List<*>)?.mapNotNull { it.obj() }?.take(8) ?: emptyList()
        return ServerConfig(url, key, turn, ice)
    }

    /** An account server address: https, a host, no path, query or user part. */
    fun cleanServer(raw: String?): String? {
        val text = raw?.trim()?.trimEnd('/') ?: return null
        val uri = try {
            URI(text)
        } catch (_: Exception) {
            return null
        }
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrEmpty() || uri.userInfo != null) return null
        if (!uri.rawPath.isNullOrEmpty() || uri.rawQuery != null || uri.rawFragment != null) return null
        val port = if (uri.port > 0) ":${uri.port}" else ""
        return "https://${uri.host.lowercase()}$port"
    }

    /** Hand-typed server details. */
    fun manual(server: String, key: String): ServerConfig? = readConfig(mapOf("supabaseUrl" to server, "publishableKey" to key))
}
