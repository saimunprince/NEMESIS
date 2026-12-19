package com.jarvis.companion.protocol

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * The phone's side of the trusted-device protocol v1 (docs/DEVICE_PROTOCOL.md).
 *
 * Shapes, names and the pure steps: random ids, the 6-digit enrolment code, the enrolment
 * message and signed requests. No storage, no network and no clock of its own, so every rule
 * here is covered by JVM unit tests against the PC's fixed vectors.
 */
object DeviceProtocol {
    const val VERSION = 1L

    /** Broadcast events on the account channel "remote-<user id>". */
    object Event {
        // phone -> PC
        const val ENROL = "device-enrol"
        const val REQUEST = "device-request"

        // PC -> phone (device protocol)
        const val ENROL_REPLY = "device-enrol-reply"
        const val ENROLLED = "device-enrolled"
        const val ENROL_REFUSED = "device-enrol-refused"
        const val SESSION = "device-session"
        const val REFUSED = "device-refused"
        const val REVOKED = "device-revoked"
        const val PERMISSIONS = "device-permissions"
        const val APPROVE_RESULT = "device-approve-result"

        /**
         * Not in protocol v1 yet: the PC does not announce its "ask before" questions to phones.
         * Proposed in docs/ANDROID_PLAN.md (section 9); the app listens for it so approvals work
         * as soon as the PC sends it. Payload: { target, approvalId, question, expiresAt }.
         */
        const val APPROVAL_ASKED = "device-approval-asked"

        /** Not in protocol v1 either: the PC's answer to a proposed "say" request (see [Kind.SAY]). */
        const val SAY_RESULT = "device-say-result"

        // PC -> phone (the call, unchanged from before v1)
        const val ANSWER = "earbud-answer"
        const val ICE = "earbud-ice"
        const val STATE = "earbud-state"
        const val HANGUP = "earbud-hangup"
        const val TASKS = "agent-tasks"
    }

    /** Request kinds (section 6). */
    object Kind {
        const val SESSION = "session"
        const val OFFER = "offer"
        const val ICE = "ice"
        const val HANGUP = "hangup"
        const val CHAT = "chat"
        const val CHARACTER = "character"
        const val APPROVE = "approve"
        const val COMPUTER = "computer"

        /**
         * Proposed, NOT in protocol v1: a typed message to Jarvis, body { target, id, text }, answered
         * by "device-say-result" { deviceId, target, id, ok, code }. A v1 PC refuses it. Sent only
         * when the app's TYPED_CHAT flag is on (off by default); see docs/ANDROID_PLAN.md.
         */
        const val SAY = "say"
    }

    /** Kinds proposed for a later protocol version, with the permission each would need. */
    val PROPOSED_KIND_PERMISSION: Map<String, String?> = mapOf(Kind.SAY to Permission.TALK)

    object Permission {
        const val TALK = "talk"
        const val PROGRESS = "progress"
        const val SEND_PHOTO = "send_photo"
        const val APPROVE = "approve"
        const val SETTINGS = "settings"
        const val COMPUTER = "computer"
        val ALL = listOf(TALK, PROGRESS, SEND_PHOTO, APPROVE, SETTINGS, COMPUTER)
        val DEFAULT = listOf(TALK, PROGRESS)
    }

    /** The permission each kind needs; null = any enrolled device (starting a session). */
    val KIND_PERMISSION: Map<String, String?> = mapOf(
        Kind.SESSION to null,
        Kind.OFFER to Permission.TALK,
        Kind.ICE to Permission.TALK,
        Kind.HANGUP to Permission.TALK,
        Kind.CHAT to Permission.TALK,
        Kind.CHARACTER to Permission.SETTINGS,
        Kind.APPROVE to Permission.APPROVE,
        Kind.COMPUTER to Permission.COMPUTER,
    )

    // Values the PC uses (electron/services/devices/protocol.js); first values there, not measured.
    const val WINDOW_MS = 60_000L
    const val SESSION_EARLY_MS = 60_000L
    const val ENROL_CODE_MS = 5 * 60_000L
    const val MAX_REQUEST_CHARS = 300_000

    private val ID22 = Regex("^[A-Za-z0-9_-]{22}$")
    private val TARGET = Regex("^[A-Za-z0-9_-]{8,80}$")
    private val APPROVAL_ID = Regex("^[0-9a-f]{32}$")

    fun isId22(s: String?) = s != null && ID22.matches(s)
    fun isTarget(s: String?) = s != null && TARGET.matches(s)
    fun isApprovalId(s: String?) = s != null && APPROVAL_ID.matches(s)

    // ── base64 ────────────────────────────────────────────────────────────────────────────────
    fun b64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)
    fun fromB64(text: String): ByteArray = Base64.getDecoder().decode(text)
    fun b64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun fromB64url(text: String): ByteArray = Base64.getUrlDecoder().decode(text.trimEnd('='))

    /** 16 random bytes, base64url without padding: a device id, a nonce or a session id. */
    fun randomId(random: SecureRandom = SecureRandom()): String = ByteArray(16).also(random::nextBytes).let(::b64url)

    /**
     * The 6-digit code both screens show:
     * SHA-256(SPKI DER || phone nonce bytes || PC nonce bytes), first 4 bytes as an unsigned
     * big-endian integer, mod 1 000 000, with leading zeros.
     */
    fun pairingCode(publicKeySpkiB64: String, phoneNonce: String, pcNonce: String): String {
        val sha = MessageDigest.getInstance("SHA-256")
        sha.update(fromB64(publicKeySpkiB64))
        sha.update(fromB64url(phoneNonce))
        sha.update(fromB64url(pcNonce))
        val d = sha.digest()
        val n = ((d[0].toLong() and 0xff) shl 24) or ((d[1].toLong() and 0xff) shl 16) or
            ((d[2].toLong() and 0xff) shl 8) or (d[3].toLong() and 0xff)
        return (n % 1_000_000L).toString().padStart(6, '0')
    }

    /** "389712" as "389 712". */
    fun showCode(code: String): String = if (code.length == 6) code.substring(0, 3) + " " + code.substring(3) else code

    /** The enrolment message (section 3, step 1). */
    fun enrolMessage(deviceId: String, name: String, publicKeySpkiB64: String, nonce: String, target: String): Map<String, Any?> {
        require(isId22(deviceId) && isId22(nonce) && isTarget(target)) { "bad id" }
        val clean = name.replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").trim().take(60).ifEmpty { "Android phone" }
        return linkedMapOf(
            "type" to "enrol",
            "v" to VERSION,
            "deviceId" to deviceId,
            "name" to clean,
            "platform" to "android",
            "publicKey" to publicKeySpkiB64,
            "nonce" to nonce,
            "target" to target,
        )
    }

    /** The fields that are signed, in the envelope's shape (section 5), without `sig`. */
    fun unsignedEnvelope(deviceId: String, sessionId: String, counter: Long, ts: Long, kind: String, body: Map<String, Any?>, proposed: Boolean = false): Map<String, Any?> {
        require(isId22(deviceId) && isId22(sessionId)) { "bad id" }
        require(kind in KIND_PERMISSION || (proposed && kind in PROPOSED_KIND_PERMISSION)) { "unknown kind $kind" }
        require(isTarget(body["target"] as? String)) { "body.target missing" }
        require(counter in 1..Json.MAX_SAFE_INTEGER && ts in 1..Json.MAX_SAFE_INTEGER) { "bad counter or time" }
        return linkedMapOf(
            "v" to VERSION,
            "deviceId" to deviceId,
            "sessionId" to sessionId,
            "counter" to counter,
            "ts" to ts,
            "kind" to kind,
            "body" to body,
        )
    }

    /**
     * A signed request: the canonical JSON of [unsignedEnvelope] signed with [key], the signature
     * in the preferred 64-byte P1363 form, base64url without padding. Throws when the request has
     * no canonical form (a fraction anywhere) or is larger than the PC accepts.
     */
    fun signedEnvelope(key: DeviceKey, deviceId: String, sessionId: String, counter: Long, ts: Long, kind: String, body: Map<String, Any?>, proposed: Boolean = false): Map<String, Any?> {
        val unsigned = unsignedEnvelope(deviceId, sessionId, counter, ts, kind, body, proposed)
        val text = Json.canonical(unsigned)
        val sig = EcSignatures.toP1363(key.sign(text.toByteArray(Charsets.UTF_8)))
        val env = LinkedHashMap(unsigned)
        env["sig"] = b64url(sig)
        // The PC measures JSON.stringify of the whole payload; canonical text is the same length.
        require(Json.canonical(env).length <= MAX_REQUEST_CHARS) { "request too large" }
        return env
    }

    /** Permission names from a message, known ones only, each once, in the fixed order. */
    fun cleanPermissions(list: List<String>): List<String> = Permission.ALL.filter { it in list.toSet() }
}

/** The phone's device key: P-256, private half kept where it cannot be read out. */
interface DeviceKey {
    /** The public key as SPKI DER. */
    val publicKeySpki: ByteArray

    /** ECDSA with SHA-256 over [data]; DER or P1363 form. */
    fun sign(data: ByteArray): ByteArray
}

/** ECDSA signature forms: Android Keystore (and Java) make DER; the PC prefers 64-byte P1363 r||s. */
object EcSignatures {
    /** P1363 (64 bytes) as is; DER converted. Throws on anything else. */
    fun toP1363(sig: ByteArray): ByteArray {
        if (sig.size >= 8 && sig[0] == 0x30.toByte()) {
            try {
                return derToP1363(sig)
            } catch (e: IllegalArgumentException) {
                if (sig.size != 64) throw e
            } catch (e: IndexOutOfBoundsException) {
                if (sig.size != 64) throw IllegalArgumentException("bad DER")
            }
        }
        require(sig.size == 64) { "not a DER or P1363 signature" }
        return sig
    }

    private fun derToP1363(sig: ByteArray): ByteArray {
        var i = 1
        val seqLen = readLen(sig, i).also { i = it.second }.first
        require(seqLen == sig.size - i) { "bad DER length" }
        val r = readInt(sig, i).also { i = it.second }.first
        val s = readInt(sig, i).also { i = it.second }.first
        require(i == sig.size) { "trailing bytes" }
        return fixed32(r) + fixed32(s)
    }

    /** 64-byte P1363 to DER (for Java's verifier in tests). */
    fun toDer(p1363: ByteArray): ByteArray {
        require(p1363.size == 64)
        fun intDer(x: ByteArray): ByteArray {
            var v = x.dropWhile { it == 0.toByte() }.toByteArray()
            if (v.isEmpty()) v = byteArrayOf(0)
            if (v[0].toInt() and 0x80 != 0) v = byteArrayOf(0) + v
            return byteArrayOf(0x02, v.size.toByte()) + v
        }
        val body = intDer(p1363.copyOfRange(0, 32)) + intDer(p1363.copyOfRange(32, 64))
        return byteArrayOf(0x30, body.size.toByte()) + body
    }

    private fun readLen(b: ByteArray, at: Int): Pair<Int, Int> {
        val first = b[at].toInt() and 0xff
        if (first < 0x80) return first to at + 1
        require(first == 0x81) { "unsupported DER length" }
        return (b[at + 1].toInt() and 0xff) to at + 2
    }

    private fun readInt(b: ByteArray, at: Int): Pair<ByteArray, Int> {
        require(b[at] == 0x02.toByte()) { "expected INTEGER" }
        val (len, start) = readLen(b, at + 1)
        require(len in 1..33 && start + len <= b.size) { "bad INTEGER" }
        return b.copyOfRange(start, start + len) to start + len
    }

    private fun fixed32(x: ByteArray): ByteArray {
        val v = x.dropWhile { it == 0.toByte() }.toByteArray()
        require(v.size <= 32) { "INTEGER too long" }
        return ByteArray(32 - v.size) + v
    }
}
