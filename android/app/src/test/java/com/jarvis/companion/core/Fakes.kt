package com.jarvis.companion.core

import com.jarvis.companion.protocol.DeviceKey
import com.jarvis.companion.protocol.DeviceProtocol
import com.jarvis.companion.protocol.EcSignatures
import com.jarvis.companion.protocol.Json
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec

/** A clock that moves only when the test moves it; timers run in time order. */
class FakeScheduler(var time: Long = 1_766_140_000_000L) : Scheduler {
    private class Job(val at: Long, val seq: Long, val run: () -> Unit) {
        var cancelled = false
    }

    private val jobs = ArrayList<Job>()
    private var seq = 0L

    override fun now(): Long = time

    override fun after(ms: Long, run: () -> Unit): Cancel {
        val job = Job(time + ms, seq++, run)
        jobs.add(job)
        return Cancel { job.cancelled = true }
    }

    override fun post(run: () -> Unit) = run()

    fun advance(ms: Long) {
        val end = time + ms
        while (true) {
            val next = jobs.filter { !it.cancelled && it.at <= end }.minWithOrNull(compareBy<Job>({ it.at }, { it.seq })) ?: break
            jobs.remove(next)
            time = next.at
            next.run()
        }
        time = end
        jobs.removeAll { it.cancelled }
    }
}

/**
 * The account channel, recorded. [sent] holds what went out; [attempts] holds every send the
 * controller tried, including ones refused because the channel was closed, so a test can prove
 * that the controller itself sent nothing (not only that the fake dropped it).
 *
 * [reportsClose]: close() tells the listener CLOSED, as the real RealtimeChannel does. False
 * checks that the controller does not depend on that report.
 */
class FakeChannel(private val reportsClose: Boolean = true) : RemoteChannel {
    var listener: RemoteChannel.Listener? = null
    val sent = ArrayList<Pair<String, Map<String, Any?>>>()
    val attempts = ArrayList<Pair<String, Map<String, Any?>>>()
    var open = false
    var closed = false
    var tokens = ArrayList<String>()

    override fun open(listener: RemoteChannel.Listener) {
        this.listener = listener
    }

    /** The server accepted the join. */
    fun up() {
        open = true
        listener!!.onStatus(ChannelStatus.OPEN, "")
    }

    fun down() {
        open = false
        listener!!.onStatus(ChannelStatus.FAILED, "offline")
    }

    override fun send(event: String, payload: Map<String, Any?>): Boolean {
        // What goes over the wire is JSON: round-trip it, as the PC would read it.
        val wire = event to Json.parse(Json.canonical(payload)) as Map<String, Any?>
        attempts.add(wire)
        if (!open || closed) return false
        sent.add(wire)
        return true
    }

    override fun updateToken(accessToken: String) {
        tokens.add(accessToken)
    }

    override fun close() {
        if (closed) return
        closed = true
        open = false
        if (reportsClose) listener?.onStatus(ChannelStatus.CLOSED, "")
    }

    fun attemptedRequests() = attempts.filter { it.first == DeviceProtocol.Event.REQUEST }.map { it.second }

    fun pc(event: String, payload: Map<String, Any?>) = listener!!.onBroadcast(event, payload)

    fun presence(vararg desktops: Map<String, Any?>) = listener!!.onPresence(mapOf("desktop" to desktops.toList()))

    fun requests() = sent.filter { it.first == DeviceProtocol.Event.REQUEST }.map { it.second }

    fun last() = sent.last()
}

/** A software P-256 key standing in for the Keystore one: DER signatures, like Android's. */
class SoftwareKey : DeviceKey {
    private val private: PrivateKey
    override val publicKeySpki: ByteArray

    init {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        val pair = gen.generateKeyPair()
        private = pair.private
        publicKeySpki = pair.public.encoded
    }

    override fun sign(data: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run {
        initSign(private)
        update(data)
        sign()
    }

    /** The PC's check (protocol.js): the signature over the canonical JSON of the envelope without sig. */
    fun verifies(envelope: Map<String, Any?>): Boolean {
        val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(publicKeySpki))
        val text = Json.canonical(envelope - "sig")
        return Signature.getInstance("SHA256withECDSA").run {
            initVerify(pub)
            update(text.toByteArray(Charsets.UTF_8))
            verify(EcSignatures.toDer(DeviceProtocol.fromB64url(envelope["sig"] as String)))
        }
    }
}

class FakeIdentities : IdentityStore {
    var made: DeviceIdentity? = null
    var key = SoftwareKey()
    var fail = false

    override fun load(): DeviceIdentity? = made

    override fun create(): DeviceIdentity {
        if (fail) throw IllegalStateException("no keystore")
        key = SoftwareKey()
        return DeviceIdentity(DeviceProtocol.randomId(), key).also { made = it }
    }
}

/** A call engine that records what the controller asked of it; the test plays the network. */
class FakeCall : CallEngine {
    var listener: CallEngine.Listener? = null
    var iceServers: List<Map<String, Any?>>? = null
    var gotAnswer: String? = null
    val candidates = ArrayList<Map<String, Any?>>()
    var mutedNow = false
    var ended = false
    var ready = true
    var buffered = 0L
    val texts = ArrayList<String>()
    val chunks = ArrayList<ByteArray>()

    override fun start(iceServers: List<Map<String, Any?>>, listener: CallEngine.Listener) {
        this.iceServers = iceServers
        this.listener = listener
    }

    override fun setAnswer(sdp: String) {
        gotAnswer = sdp
    }

    override fun addCandidates(candidates: List<Map<String, Any?>>) {
        this.candidates.addAll(candidates)
    }

    override fun setMuted(muted: Boolean) {
        mutedNow = muted
    }

    override fun photoReady() = ready && !ended

    override fun sendText(text: String): Boolean {
        if (!photoReady()) return false
        texts.add(text)
        return true
    }

    override fun sendBytes(bytes: ByteArray): Boolean {
        if (!photoReady()) return false
        chunks.add(bytes)
        return true
    }

    override fun buffered() = buffered

    override fun end() {
        ended = true
    }
}
