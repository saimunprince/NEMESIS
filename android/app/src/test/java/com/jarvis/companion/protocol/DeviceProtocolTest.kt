package com.jarvis.companion.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec

/**
 * The phone's side of docs/DEVICE_PROTOCOL.md v1, against the PC's fixed vectors in
 * tests/node/devices-protocol.test.js (19 Dec 2026). If one of these fails, the PC will refuse
 * this app's messages.
 */
class DeviceProtocolTest {
    private val vectorSpki = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENNLBEQSgc08HSSoLX4hkUA+QyPRsA8EaWU1l/xijEwjsCINr09lPrtaMWtvCZbnqUYvmk6pBez21n3gDh0KwZw=="
    private val vectorPkcs8 = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgJ+/vY8yfpbAl0dxgo5VviL4kpmnoh8k6C8v6GRAYYlmhRANCAAQ00sERBKBzTwdJKgtfiGRQD5DI9GwDwRpZTWX/GKMTCOwIg2vT2U+u1oxa28JluepRi+aTqkF7PbWfeAOHQrBn"

    /** A software key standing in for the Android Keystore one: same algorithm, DER signatures. */
    private class SoftwareKey(private val private: PrivateKey, override val publicKeySpki: ByteArray) : DeviceKey {
        override fun sign(data: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run {
            initSign(private)
            update(data)
            sign()
        }
    }

    private fun vectorKey(): SoftwareKey {
        val kf = KeyFactory.getInstance("EC")
        val priv = kf.generatePrivate(PKCS8EncodedKeySpec(DeviceProtocol.fromB64(vectorPkcs8)))
        return SoftwareKey(priv, DeviceProtocol.fromB64(vectorSpki))
    }

    private fun freshKey(): SoftwareKey {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        val pair = gen.generateKeyPair()
        return SoftwareKey(pair.private, pair.public.encoded)
    }

    private fun verify(spki: ByteArray, text: String, sigB64url: String): Boolean {
        val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki))
        val p1363 = DeviceProtocol.fromB64url(sigB64url)
        assertEquals("the PC prefers the 64-byte P1363 form", 64, p1363.size)
        return Signature.getInstance("SHA256withECDSA").run {
            initVerify(pub)
            update(text.toByteArray(Charsets.UTF_8))
            verify(EcSignatures.toDer(p1363))
        }
    }

    @Test
    fun canonicalJson_documentedExample() {
        val env = mapOf(
            "v" to 1, "ts" to 1766140000000L, "sessionId" to "BBBBBBBBBBBBBBBBBBBBBB", "kind" to "hangup",
            "deviceId" to "AAAAAAAAAAAAAAAAAAAAAA", "counter" to 5, "body" to mapOf("target" to "pc-1", "callId" to "c1"),
        )
        assertEquals(
            """{"body":{"callId":"c1","target":"pc-1"},"counter":5,"deviceId":"AAAAAAAAAAAAAAAAAAAAAA","kind":"hangup","sessionId":"BBBBBBBBBBBBBBBBBBBBBB","ts":1766140000000,"v":1}""",
            Json.canonical(env),
        )
    }

    @Test
    fun canonicalJson_escapesNestingAndUpperCaseFirst() {
        // The PC's vector: { b: 'a\u0001"\\/é\n', a: [1, null, true, { z: 1, Z: 2 }] }
        val value = mapOf("b" to "a\u0001\"\\/é\n", "a" to listOf(1, null, true, mapOf("z" to 1, "Z" to 2)))
        assertEquals("""{"a":[1,null,true,{"Z":2,"z":1}],"b":"a\u0001\"\\/é\n"}""".let { expectedPcText() }, Json.canonical(value))
    }

    /** The PC's expected text, written with escapes spelled out so nothing is lost in Kotlin quoting. */
    private fun expectedPcText(): String {
        val bs = "\\"
        return "{\"a\":[1,null,true,{\"Z\":2,\"z\":1}],\"b\":\"a${bs}u0001$bs\"$bs$bs/é${bs}n\"}"
    }

    @Test
    fun canonicalJson_controlCharactersAndSurrogatesLikeJsonStringify() {
        assertEquals("\"\\b\\t\\n\\f\\r\\u001f\\u0000\"", Json.canonical("\b\t\n\u000C\r\u001f\u0000"))
        // A pair is written as is; a lone half as a lowercase escape (JSON.stringify since ES2019).
        assertEquals("\"\uD83D\uDE00\"", Json.canonical("\uD83D\uDE00"))
        assertEquals("\"\\ud83d\"", Json.canonical("\uD83D"))
        assertEquals("\"\\ude00x\"", Json.canonical("\uDE00x"))
        assertEquals("\"/\"", Json.canonical("/"))
    }

    @Test
    fun canonicalJson_integersOnly() {
        assertEquals("[-12,0,9007199254740991,5]", Json.canonical(listOf(-12, 0, Json.MAX_SAFE_INTEGER, 5.0)))
        for (bad in listOf<Any>(1.5, Double.NaN, Double.POSITIVE_INFINITY, 1L shl 60, Any())) {
            try {
                Json.canonical(mapOf("n" to bad))
                fail("expected no canonical form for $bad")
            } catch (_: Json.NotCanonical) {
            }
        }
    }

    @Test
    fun json_parseRoundTrip() {
        val text = """{"tasks":[{"id":"t1","done":2,"total":3,"status":"running","x":1.5,"ok":true,"n":null}],"at":1766140000000,"s":"a\"\\\n\u00e9\ud83d\ude00"}"""
        val v = Json.parse(text).obj()!!
        val task = v.list("tasks")!![0].obj()!!
        assertEquals(2L, task.long("done"))
        assertEquals(1.5, task["x"])
        assertEquals(true, task.bool("ok"))
        assertTrue(task.containsKey("n"))
        assertEquals("a\"\\\né\uD83D\uDE00", v.str("s"))
        assertEquals(null, Json.parseOrNull("{\"a\":1,}"))
        assertEquals(null, Json.parseOrNull("[1] 2"))
    }

    @Test
    fun pairingCode_fixedVector() {
        assertEquals("389712", DeviceProtocol.pairingCode(vectorSpki, "AAAAAAAAAAAAAAAAAAAAAA", "_____________________w"))
        assertEquals("389 712", DeviceProtocol.showCode("389712"))
    }

    @Test
    fun pairingCode_changesWithKeyOrEitherNonce() {
        val a = DeviceProtocol.pairingCode(vectorSpki, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB")
        assertNotEquals(a, DeviceProtocol.pairingCode(vectorSpki, "AAAAAAAAAAAAAAAAAAAAAQ", "BBBBBBBBBBBBBBBBBBBBBB"))
        assertNotEquals(a, DeviceProtocol.pairingCode(vectorSpki, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBCB"))
        assertTrue(Regex("^\\d{6}$").matches(a))
    }

    @Test
    fun randomIds_are22Base64urlCharacters() {
        repeat(50) { assertTrue(DeviceProtocol.isId22(DeviceProtocol.randomId())) }
    }

    @Test
    fun enrolMessage_shape() {
        val msg = DeviceProtocol.enrolMessage("AAAAAAAAAAAAAAAAAAAAAA", "Pixel 9\u0007 · Jarvis", vectorSpki, "BBBBBBBBBBBBBBBBBBBBBB", "pc-12345678")
        assertEquals(setOf("type", "v", "deviceId", "name", "platform", "publicKey", "nonce", "target"), msg.keys)
        assertEquals("enrol", msg["type"])
        assertEquals(1L, msg["v"])
        assertEquals("android", msg["platform"])
        assertEquals("Pixel 9  · Jarvis", msg["name"])
        try {
            DeviceProtocol.enrolMessage("short", "x", vectorSpki, "BBBBBBBBBBBBBBBBBBBBBB", "pc-12345678")
            fail("a bad device id must not be sent")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun vectorKey_signsTheDocumentedEnvelope() {
        val key = vectorKey()
        val env = DeviceProtocol.signedEnvelope(key, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB", 5, 1766140000000L, "hangup", mapOf("target" to "pc-12345678", "callId" to "c1"))
        val signed = Json.canonical(env - "sig")
        assertEquals(
            """{"body":{"callId":"c1","target":"pc-12345678"},"counter":5,"deviceId":"AAAAAAAAAAAAAAAAAAAAAA","kind":"hangup","sessionId":"BBBBBBBBBBBBBBBBBBBBBB","ts":1766140000000,"v":1}""",
            signed,
        )
        assertTrue(verify(DeviceProtocol.fromB64(vectorSpki), signed, env["sig"] as String))
        val sig = env["sig"] as String
        assertTrue("the PC accepts 80 to 120 characters", sig.length in 80..120)
        assertTrue(Regex("^[A-Za-z0-9_-]+$").matches(sig))
    }

    @Test
    fun signature_failsForATamperedBodyOrAnotherKey() {
        val key = freshKey()
        val env = DeviceProtocol.signedEnvelope(key, DeviceProtocol.randomId(), DeviceProtocol.randomId(), 10, 1766140000000L, "offer", mapOf("target" to "pc-12345678", "callId" to "c1", "sdp" to "v=0", "iceServers" to emptyList<Any>()))
        val sig = env["sig"] as String
        val text = Json.canonical(env - "sig")
        assertTrue(verify(key.publicKeySpki, text, sig))
        assertFalse(verify(freshKey().publicKeySpki, text, sig))
        val tampered = Json.canonical((env - "sig") + ("body" to mapOf("target" to "pc-12345678", "callId" to "c1", "sdp" to "v=1", "iceServers" to emptyList<Any>())))
        assertFalse(verify(key.publicKeySpki, tampered, sig))
        val moved = Json.canonical((env - "sig") + ("counter" to 11L))
        assertFalse(verify(key.publicKeySpki, moved, sig))
    }

    @Test
    fun envelope_refusesWhatThePcWouldRefuse() {
        val key = freshKey()
        val id = DeviceProtocol.randomId()
        val cases = listOf<() -> Unit>(
            { DeviceProtocol.signedEnvelope(key, id, id, 1, 1, "shell", mapOf("target" to "pc-12345678")) },
            { DeviceProtocol.signedEnvelope(key, id, id, 1, 1, "hangup", mapOf("callId" to "c1")) },
            { DeviceProtocol.signedEnvelope(key, id, id, 0, 1, "hangup", mapOf("target" to "pc-12345678")) },
            { DeviceProtocol.signedEnvelope(key, "short", id, 1, 1, "hangup", mapOf("target" to "pc-12345678")) },
            { DeviceProtocol.signedEnvelope(key, id, id, 1, 1, "hangup", mapOf("target" to "pc-12345678", "n" to 0.5)) },
            { DeviceProtocol.signedEnvelope(key, id, id, 1, 1, "offer", mapOf("target" to "pc-12345678", "sdp" to "x".repeat(DeviceProtocol.MAX_REQUEST_CHARS))) },
        )
        for ((i, case) in cases.withIndex()) {
            try {
                case()
                fail("case $i should have been refused")
            } catch (_: IllegalArgumentException) {
            }
        }
    }

    @Test
    fun ecSignatures_derAndP1363RoundTrip() {
        val key = freshKey()
        repeat(40) {
            val der = key.sign("x$it".toByteArray())
            val p = EcSignatures.toP1363(der)
            assertEquals(64, p.size)
            assertArrayEquals(der, EcSignatures.toDer(p))
            assertArrayEquals(p, EcSignatures.toP1363(p))
        }
    }

    @Test
    fun permissions_cleanedInTheFixedOrder() {
        assertEquals(listOf("talk", "progress"), DeviceProtocol.Permission.DEFAULT)
        assertEquals(listOf("talk", "computer"), DeviceProtocol.cleanPermissions(listOf("computer", "talk", "root", "talk")))
        assertEquals("talk", DeviceProtocol.KIND_PERMISSION["offer"])
        assertEquals("settings", DeviceProtocol.KIND_PERMISSION["character"])
        assertEquals(null, DeviceProtocol.KIND_PERMISSION["session"])
    }

    /**
     * Writes one envelope signed by this code for a cross-check with the PC's own verifier
     * (electron/services/devices/protocol.js); see docs/ANDROID_PLAN.md section 9 for the run.
     */
    @Test
    fun writesAnInteropSample() {
        val key = freshKey()
        val body = mapOf("target" to "pc-12345678", "callId" to "c-é-\uD83D\uDE00", "from" to "phone", "candidates" to listOf(mapOf("candidate" to "candidate:1 1 udp 1 10.0.0.1 5000 typ host", "sdpMid" to "0", "sdpMLineIndex" to 0)))
        val env = DeviceProtocol.signedEnvelope(key, DeviceProtocol.randomId(), DeviceProtocol.randomId(), 1766140000123L, 1766140000123L, "ice", body)
        val out = File("build/interop")
        out.mkdirs()
        File(out, "android-envelope.json").writeText(Json.canonical(mapOf("publicKey" to DeviceProtocol.b64(key.publicKeySpki), "envelope" to env)))
        // The enrolment message this app sends, and a request of the proposed kind "say" (a v1 PC refuses it).
        val enrol = DeviceProtocol.enrolMessage(DeviceProtocol.randomId(), "Pixel 9 · Android app", DeviceProtocol.b64(key.publicKeySpki), DeviceProtocol.randomId(), "pc-12345678")
        File(out, "android-enrol.json").writeText(Json.canonical(enrol))
        val say = DeviceProtocol.signedEnvelope(key, DeviceProtocol.randomId(), DeviceProtocol.randomId(), 1766140000124L, 1766140000124L, "say", mapOf("target" to "pc-12345678", "id" to DeviceProtocol.randomId(), "text" to "hello"), proposed = true)
        File(out, "android-say.json").writeText(Json.canonical(say))
    }

    @Test
    fun proposedKinds_onlyWhenAskedFor() {
        val key = freshKey()
        try {
            DeviceProtocol.signedEnvelope(key, DeviceProtocol.randomId(), DeviceProtocol.randomId(), 1, 1, "say", mapOf("target" to "pc-12345678"))
            fail("a proposed kind must not be signed by default")
        } catch (_: IllegalArgumentException) {
        }
    }
}
