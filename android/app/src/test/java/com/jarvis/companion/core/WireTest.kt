package com.jarvis.companion.core

import com.jarvis.companion.net.AccountApi
import com.jarvis.companion.net.AuthResult
import com.jarvis.companion.protocol.Json
import com.jarvis.companion.protocol.obj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The realtime frames, the link and config checks, the sign-in replies and the voice settings. */
class WireTest {
    private val user = "6f1c2d3e-0000-4000-8000-1234567890ab"

    @Test
    fun phoenix_joinIsAPrivateChannelWithBroadcastAndPresence() {
        val topic = Phoenix.topic(user)
        assertEquals("realtime:remote-$user", topic)
        val join = Json.parse(Phoenix.join(topic, "1", "jwt-token")).obj()!!
        assertEquals("phx_join", join["event"])
        assertEquals("1", join["ref"])
        assertEquals("1", join["join_ref"])
        val config = join["payload"].obj()!!["config"].obj()!!
        assertEquals(true, config["private"])
        assertEquals(mapOf("ack" to false, "self" to false), config["broadcast"])
        assertEquals("phone", config["presence"].obj()!!["key"])
        assertEquals("jwt-token", join["payload"].obj()!!["access_token"])
    }

    @Test
    fun phoenix_badUserIdIsNeverPutIntoATopic() {
        try {
            Phoenix.topic("x\",\"topic\":\"other")
            throw AssertionError("expected a refusal")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun phoenix_broadcastAndTrackFramesAndDecoding() {
        val topic = Phoenix.topic(user)
        val b = Json.parse(Phoenix.broadcast(topic, "1", "7", "device-request", mapOf("v" to 1))).obj()!!
        assertEquals("broadcast", b["event"])
        assertEquals(mapOf("type" to "broadcast", "event" to "device-request", "payload" to mapOf("v" to 1L)), b["payload"])
        val t = Json.parse(Phoenix.track(topic, "1", "8", mapOf("role" to "phone"))).obj()!!
        assertEquals("presence", t["event"])
        assertEquals("track", t["payload"].obj()!!["event"])

        val m = Phoenix.decode("""{"topic":"$topic","event":"broadcast","payload":{"type":"broadcast","event":"earbud-answer","payload":{"callId":"c1","sdp":"v=0"}},"ref":null}""")!!
        assertEquals("broadcast", m.event)
        assertNull(m.ref)
        val reply = Phoenix.decode("""{"topic":"$topic","event":"phx_reply","payload":{"status":"ok","response":{}},"ref":"1","join_ref":"1"}""")!!
        assertEquals("ok", Phoenix.replyStatus(reply))
        assertNull(Phoenix.decode("not json"))
        assertNull(Phoenix.decode("""{"event":"x"}"""))
    }

    @Test
    fun presence_syncJoinsAndLeavesByRef() {
        val set = PresenceSet()
        set.sync(mapOf("desktop" to mapOf("metas" to listOf(mapOf("phx_ref" to "a", "deviceId" to "pc-1")))))
        set.diff(
            joins = mapOf("desktop" to mapOf("metas" to listOf(mapOf("phx_ref" to "b", "deviceId" to "pc-2"))), "phone" to mapOf("metas" to listOf(mapOf("phx_ref" to "p")))),
            leaves = mapOf("desktop" to mapOf("metas" to listOf(mapOf("phx_ref" to "a")))),
        )
        assertEquals(listOf("pc-2"), set.entries()["desktop"]!!.map { it["deviceId"] })
        assertEquals(1, set.entries()["phone"]!!.size)
        set.diff(emptyMap(), mapOf("desktop" to mapOf("metas" to listOf(mapOf("phx_ref" to "b")))))
        assertNull(set.entries()["desktop"])
    }

    @Test
    fun link_configUrlFromThePcsPhoneLink() {
        assertEquals(LinkConfig.Result.Ok("https://jarvis.example.org/phone/config.json", false, "jarvis.example.org"), LinkConfig.configUrl("https://jarvis.example.org/phone/index.html"))
        assertEquals(LinkConfig.Result.Ok("https://jarvis.example.org/phone/config.json", false, "jarvis.example.org"), LinkConfig.configUrl("https://Jarvis.Example.org/phone/"))
        assertEquals(LinkConfig.Result.Ok("https://192.168.1.20:47899/config.json", true, "192.168.1.20:47899"), LinkConfig.configUrl("https://192.168.1.20:47899"))
        assertEquals(LinkConfig.Result.Ok("https://jarvis.example.org/config.json", false, "jarvis.example.org"), LinkConfig.configUrl("jarvis.example.org"))
        assertEquals(LinkConfig.Result.Bad("not_https"), LinkConfig.configUrl("http://jarvis.example.org"))
        assertEquals(LinkConfig.Result.Bad("empty"), LinkConfig.configUrl("  "))
        assertEquals(LinkConfig.Result.Bad("not_a_link"), LinkConfig.configUrl("https://user:pw@jarvis.example.org"))
    }

    @Test
    fun link_configJsonIsCheckedNothingIsBuiltIn() {
        val ok = LinkConfig.readConfig(mapOf("supabaseUrl" to "https://abcd.supabase.co/", "publishableKey" to "sb_publishable_abcdefghijklmnopqrstuvwxyz", "turnUrl" to "https://x.metered.live/api"))!!
        assertEquals("https://abcd.supabase.co", ok.supabaseUrl)
        assertEquals("https://x.metered.live/api", ok.turnUrl)
        assertEquals(ok, ServerConfig.fromJson(ok.toJson()))
        assertNull(LinkConfig.readConfig(mapOf("supabaseUrl" to "http://abcd.supabase.co", "publishableKey" to "sb_publishable_abcdefghijklmnopqrstuvwxyz")))
        assertNull(LinkConfig.readConfig(mapOf("supabaseUrl" to "https://abcd.supabase.co/rest", "publishableKey" to "sb_publishable_abcdefghijklmnopqrstuvwxyz")))
        assertNull(LinkConfig.readConfig(mapOf("supabaseUrl" to "https://abcd.supabase.co", "publishableKey" to "short")))
        assertNull(LinkConfig.manual("https://abcd.supabase.co", "key with spaces in it, not a key"))
    }

    private val key = "sb_publishable_abcdefghijklmnopqrstuvwxyz"

    @Test
    fun link_thePageHostComesFromWhereTheAppReadItNeverFromTheFile() {
        // A config.json cannot name its own page host: readConfig ignores the field.
        val fromFile = LinkConfig.readConfig(mapOf("supabaseUrl" to "https://evil.example.net", "publishableKey" to key, "pageHost" to "jarvis.example.org"))!!
        assertNull(fromFile.pageHost)
        // The app's own saved copy keeps the host it read the page from.
        val saved = fromFile.copy(pageHost = "jarvis.example.org:8443")
        assertEquals(saved, ServerConfig.fromJson(saved.toJson()))
        assertEquals("evil.example.net", saved.serverHost)
        assertEquals("abcd.supabase.co:8443", LinkConfig.manual("https://abcd.supabase.co:8443", key)!!.serverHost)
        assertNull(LinkConfig.cleanHost("jarvis.example.org/path"))
    }

    @Test
    fun link_anAccountServerAwayFromThePageAndFromSupabaseIsFlagged() {
        fun cfg(server: String, page: String?) = LinkConfig.readConfig(mapOf("supabaseUrl" to server, "publishableKey" to key))!!.copy(pageHost = page)
        assertTrue(LinkConfig.serverLooksOdd(cfg("https://login.evil.example.net", "jarvis.example.org")))
        assertFalse(LinkConfig.serverLooksOdd(cfg("https://abcd.supabase.co", "jarvis.example.org")))
        assertFalse(LinkConfig.serverLooksOdd(cfg("https://jarvis.example.org:8443", "jarvis.example.org")))
        // Typed by hand: the user named the server, nothing to compare with.
        assertFalse(LinkConfig.serverLooksOdd(cfg("https://login.evil.example.net", null)))
        // A look-alike *.supabase.co project is not caught by this rule: the screen shows the host
        // and asks the user to confirm it for that reason.
        assertFalse(LinkConfig.serverLooksOdd(cfg("https://attacker.supabase.co", "jarvis.example.org")))
    }

    @Test
    fun account_readsSignInRepliesAndRefusals() {
        val ok = AccountApi.read(200, """{"access_token":"a","refresh_token":"r","expires_in":3600,"expires_at":1766143600,"user":{"id":"$user","email":"me@example.org"}}""", 0)
        ok as AuthResult.Ok
        assertEquals(1_766_143_600_000L, ok.tokens.expiresAt)
        assertEquals(user, ok.tokens.userId)
        assertEquals("invalid_credentials", (AccountApi.read(400, """{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}""", 0) as AuthResult.Failed).code)
        assertEquals("invalid_credentials", (AccountApi.read(400, """{"error":"invalid_grant","error_description":"Invalid login credentials"}""", 0) as AuthResult.Failed).code)
        assertEquals("email_not_confirmed", (AccountApi.read(400, """{"error_code":"email_not_confirmed"}""", 0) as AuthResult.Failed).code)
        assertEquals("rejected", (AccountApi.read(400, """{"error_code":"refresh_token_not_found"}""", 0) as AuthResult.Failed).code)
        assertEquals("server", (AccountApi.read(503, "", 0) as AuthResult.Failed).code)
        assertEquals("bad_reply", (AccountApi.read(200, """{"access_token":"a"}""", 0) as AuthResult.Failed).code)
    }

    @Test
    fun tuneVoice_setsTheSameOpusSettingsAsThePage() {
        val sdp = "v=0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=0\r\n"
        val tuned = CallWire.tuneVoice(sdp)
        assertTrue(tuned.contains("a=fmtp:111 minptime=10;useinbandfec=1;maxaveragebitrate=64000;usedtx=0;stereo=0"))
        val bare = CallWire.tuneVoice("v=0\r\na=rtpmap:109 opus/48000/2\r\n")
        assertTrue(bare.contains("a=rtpmap:109 opus/48000/2\r\na=fmtp:109 maxaveragebitrate=64000;useinbandfec=1;usedtx=0;stereo=0"))
        assertEquals("v=0\r\n", CallWire.tuneVoice("v=0\r\n"))
    }
}
