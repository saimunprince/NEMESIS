package com.jarvis.companion.net

import com.jarvis.companion.core.LinkConfig
import com.jarvis.companion.core.ServerConfig
import com.jarvis.companion.protocol.Json
import com.jarvis.companion.protocol.long
import com.jarvis.companion.protocol.obj
import com.jarvis.companion.protocol.str
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

/** One HTTP client for the app: the system's certificate checks, short timeouts. */
object Http {
    val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    val JSON = "application/json; charset=utf-8".toMediaType()

    /** Reads at most [max] characters of a body; more is refused. */
    fun limited(text: String, max: Int): String? = if (text.length <= max) text else null
}

/** The sign-in tokens of the account (the same Supabase account the PC and the phone page use). */
data class Tokens(val access: String, val refresh: String, val expiresAt: Long, val userId: String, val email: String)

sealed class AuthResult {
    data class Ok(val tokens: Tokens) : AuthResult()

    /** [code]: invalid_credentials, email_not_confirmed, rejected, offline, server, bad_reply. */
    data class Failed(val code: String, val message: String? = null) : AuthResult()
}

/**
 * Email and password sign-in against the account server's auth API (GoTrue: the same calls
 * supabase-js makes for the phone page). Google sign-in is not in this app: it needs a return
 * address for the app registered in the owner's account project first (docs/ANDROID_PLAN.md).
 * Blocking calls: run them off the main thread.
 */
class AccountApi(private val config: ServerConfig, private val http: OkHttpClient = Http.client, private val clock: () -> Long = System::currentTimeMillis) {
    fun password(email: String, password: String): AuthResult =
        token("password", mapOf("email" to email.trim(), "password" to password))

    fun refresh(refreshToken: String): AuthResult = token("refresh_token", mapOf("refresh_token" to refreshToken))

    /** Ends this phone's sign-in on the server too (other devices stay signed in). Best effort. */
    fun signOut(accessToken: String) {
        val req = Request.Builder()
            .url("${config.supabaseUrl}/auth/v1/logout?scope=local")
            .header("apikey", config.publishableKey)
            .header("Authorization", "Bearer $accessToken")
            .post("{}".toRequestBody(Http.JSON))
            .build()
        try {
            http.newCall(req).execute().close()
        } catch (_: IOException) {
        }
    }

    private fun token(grant: String, body: Map<String, Any?>): AuthResult {
        val req = Request.Builder()
            .url("${config.supabaseUrl}/auth/v1/token?grant_type=$grant")
            .header("apikey", config.publishableKey)
            .post(Json.canonical(body).toRequestBody(Http.JSON))
            .build()
        val (status, text) = try {
            http.newCall(req).execute().use { it.code to it.body.string() }
        } catch (e: SSLException) {
            return AuthResult.Failed("untrusted_certificate")
        } catch (e: IOException) {
            return AuthResult.Failed("offline")
        }
        return read(status, text, clock())
    }

    companion object {
        private val REJECTED = setOf(
            "session_not_found", "refresh_token_not_found", "refresh_token_already_used", "bad_jwt", "user_not_found",
            "session_expired", "invalid_jwt", "user_banned",
        )

        /** Reads the server's answer (pure, for tests). */
        fun read(status: Int, text: String, now: Long): AuthResult {
            val m = Json.parseOrNull(text).obj()
            if (status in 200..299) {
                m ?: return AuthResult.Failed("bad_reply")
                val access = m.str("access_token") ?: return AuthResult.Failed("bad_reply")
                val refresh = m.str("refresh_token") ?: return AuthResult.Failed("bad_reply")
                val user = m["user"].obj() ?: return AuthResult.Failed("bad_reply")
                val id = user.str("id") ?: return AuthResult.Failed("bad_reply")
                val expiresIn = m.long("expires_in") ?: 3600L
                val expiresAt = m.long("expires_at")?.let { it * 1000 } ?: (now + expiresIn * 1000)
                return AuthResult.Ok(Tokens(access, refresh, expiresAt, id, user.str("email") ?: ""))
            }
            if (status >= 500) return AuthResult.Failed("server")
            val code = m?.str("error_code") ?: m?.str("code")?.takeIf { it.any(Char::isLetter) }
            val described = (m?.str("error_description") ?: m?.str("msg") ?: m?.str("message"))
            val c = when {
                code == "invalid_credentials" || described?.contains("Invalid login credentials", ignoreCase = true) == true -> "invalid_credentials"
                code == "email_not_confirmed" || described?.contains("Email not confirmed", ignoreCase = true) == true -> "email_not_confirmed"
                code in REJECTED || status == 401 || status == 403 -> "rejected"
                code == "invalid_grant" || m?.str("error") == "invalid_grant" -> "rejected"
                else -> "server"
            }
            return AuthResult.Failed(c, described?.take(200))
        }
    }
}

/** Reads `config.json` next to the PC's phone page (see [LinkConfig]). Blocking. */
object ConfigFetch {
    sealed class Result {
        data class Ok(val config: ServerConfig) : Result()

        /** [code]: not_https, not_a_link, untrusted_certificate, offline, not_found, not_set_up. */
        data class Failed(val code: String) : Result()
    }

    fun fetch(link: String, http: OkHttpClient = Http.client): Result {
        val target = when (val r = LinkConfig.configUrl(link)) {
            is LinkConfig.Result.Bad -> return Result.Failed(r.code)
            is LinkConfig.Result.Ok -> r
        }
        val req = Request.Builder().url(target.url).header("Cache-Control", "no-store").get().build()
        return try {
            http.newCall(req).execute().use { resp ->
                if (resp.code == 404) return Result.Failed("not_found")
                if (!resp.isSuccessful) return Result.Failed("offline")
                val text = Http.limited(resp.body.string(), 64 * 1024) ?: return Result.Failed("not_set_up")
                val cfg = Json.parseOrNull(text).obj()?.let { LinkConfig.readConfig(it) } ?: return Result.Failed("not_set_up")
                // The page host is the one this app read from, never a value in the file.
                Result.Ok(cfg.copy(pageHost = target.pageHost))
            }
        } catch (e: SSLException) {
            // The PC's Wi-Fi page uses a certificate the PC made itself. This app does not accept
            // such a certificate (it would also accept anyone else's); the owner types the server.
            Result.Failed(if (target.privateAddress) "untrusted_certificate_wifi" else "untrusted_certificate")
        } catch (e: IOException) {
            Result.Failed("offline")
        }
    }

    /** STUN, plus the owner's TURN relay list when the config names one (as the phone page). */
    fun iceServers(config: ServerConfig, http: OkHttpClient = Http.client): List<Map<String, Any?>> {
        val stun = listOf(mapOf<String, Any?>("urls" to listOf("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302")))
        if (config.iceServers.isNotEmpty()) return config.iceServers
        val url = config.turnUrl ?: return stun
        return try {
            val quick = http.newBuilder().callTimeout(5, TimeUnit.SECONDS).build()
            quick.newCall(Request.Builder().url(url).get().build()).execute().use { resp ->
                val list = Json.parseOrNull(Http.limited(resp.body.string(), 32 * 1024) ?: "") as? List<*>
                val servers = list?.mapNotNull { it.obj() }?.take(8) ?: emptyList()
                if (servers.isEmpty()) stun else stun + servers
            }
        } catch (_: Exception) {
            stun // no relay: same-Wi-Fi calls still work
        }
    }
}
