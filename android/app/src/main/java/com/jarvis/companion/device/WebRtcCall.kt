package com.jarvis.companion.device

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import com.jarvis.companion.core.CallEngine
import com.jarvis.companion.core.CallWire
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.min

/**
 * A Jarvis call over WebRTC (io.github.webrtc-sdk:android), made the way the phone page makes it:
 * the microphone's audio line both ways, a "jarvis-photo" data channel, an offer with the voice
 * settings of [CallWire.tuneVoice]. The microphone opens in [start] (only after the user tapped
 * Call and granted the permission) and closes in [end]. The call is ended when the app leaves
 * the screen (MainActivity): there is no background call service, so no background microphone.
 *
 * Builds and compiles; not run on a phone yet (none available): audio routing, echo cancelling
 * and a call to a real PC need a device run.
 */
class WebRtcCall(context: Context) : CallEngine {
    private val app = context.applicationContext
    private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var factory: PeerConnectionFactory? = null
    private var adm: JavaAudioDeviceModule? = null
    private var peer: PeerConnection? = null
    private var source: AudioSource? = null
    private var track: AudioTrack? = null
    private var photo: DataChannel? = null
    @Volatile private var listener: CallEngine.Listener? = null
    private var oldMode = AudioManager.MODE_NORMAL
    @Volatile private var ended = false

    override fun start(iceServers: List<Map<String, Any?>>, listener: CallEngine.Listener) {
        this.listener = listener
        try {
            ensureInitialized(app)
            val module = JavaAudioDeviceModule.builder(app)
                .setUseHardwareAcousticEchoCanceler(true)
                .setUseHardwareNoiseSuppressor(true)
                .setAudioRecordErrorCallback(recordErrors)
                .setSamplesReadyCallback { samples -> meter(samples.data) }
                .createAudioDeviceModule()
            adm = module
            val f = PeerConnectionFactory.builder().setAudioDeviceModule(module).createPeerConnectionFactory()
            factory = f
            val rtc = PeerConnection.RTCConfiguration(iceServers.mapNotNull(::iceServer)).apply {
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            }
            val pc = f.createPeerConnection(rtc, observer) ?: return listener.onError("no_audio")
            peer = pc
            val constraints = MediaConstraints().apply {
                optional.add(MediaConstraints.KeyValuePair("googEchoCancellation", "true"))
                optional.add(MediaConstraints.KeyValuePair("googNoiseSuppression", "true"))
                optional.add(MediaConstraints.KeyValuePair("googAutoGainControl", "true"))
            }
            source = f.createAudioSource(constraints)
            track = f.createAudioTrack("jarvis-mic", source).also { pc.addTrack(it, listOf("jarvis")) }
            photo = pc.createDataChannel(CallWire.PHOTO_CHANNEL, DataChannel.Init()).also { it.registerObserver(photoObserver) }
            routeToSpeaker(true)
            pc.createOffer(object : SdpAdapter() {
                override fun onCreateSuccess(desc: SessionDescription) {
                    val tuned = CallWire.tuneVoice(desc.description)
                    pc.setLocalDescription(object : SdpAdapter() {
                        override fun onSetSuccess() {
                            if (!ended) listener.onOffer(tuned)
                        }
                        override fun onSetFailure(error: String?) = listener.onError("network")
                    }, SessionDescription(SessionDescription.Type.OFFER, tuned))
                }
                override fun onCreateFailure(error: String?) = listener.onError("network")
            }, MediaConstraints().apply { mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true")) })
        } catch (e: Exception) {
            listener.onError("no_audio")
        }
    }

    override fun setAnswer(sdp: String) {
        val l = listener ?: return
        peer?.setRemoteDescription(object : SdpAdapter() {
            override fun onSetFailure(error: String?) = l.onConnection("failed")
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
    }

    override fun addCandidates(candidates: List<Map<String, Any?>>) {
        val pc = peer ?: return
        for (c in candidates) {
            val text = c["candidate"] as? String ?: continue
            val mid = c["sdpMid"] as? String ?: ""
            val index = (c["sdpMLineIndex"] as? Number)?.toInt() ?: 0
            try {
                pc.addIceCandidate(IceCandidate(mid, index, text))
            } catch (_: Exception) {
                // a late or duplicate candidate
            }
        }
    }

    override fun setMuted(muted: Boolean) {
        track?.setEnabled(!muted)
    }

    override fun photoReady(): Boolean = photo?.state() == DataChannel.State.OPEN

    override fun sendText(text: String): Boolean {
        val ch = photo ?: return false
        if (ch.state() != DataChannel.State.OPEN) return false
        return ch.send(DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray(Charsets.UTF_8)), false))
    }

    override fun sendBytes(bytes: ByteArray): Boolean {
        val ch = photo ?: return false
        if (ch.state() != DataChannel.State.OPEN) return false
        return ch.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
    }

    override fun buffered(): Long = photo?.bufferedAmount() ?: 0L

    override fun end() {
        if (ended) return
        ended = true
        listener = null
        try { photo?.unregisterObserver(); photo?.close(); photo?.dispose() } catch (_: Exception) {}
        try { peer?.close(); peer?.dispose() } catch (_: Exception) {}
        try { track?.dispose(); source?.dispose() } catch (_: Exception) {}
        try { factory?.dispose() } catch (_: Exception) {}
        try { adm?.release() } catch (_: Exception) {}
        photo = null; peer = null; track = null; source = null; factory = null; adm = null
        routeToSpeaker(false)
    }

    private fun iceServer(m: Map<String, Any?>): PeerConnection.IceServer? {
        val urls = when (val u = m["urls"]) {
            is String -> listOf(u)
            is List<*> -> u.filterIsInstance<String>()
            else -> return null
        }.filter { it.startsWith("stun:") || it.startsWith("turn:") || it.startsWith("turns:") }.take(4)
        if (urls.isEmpty()) return null
        val b = PeerConnection.IceServer.builder(urls)
        (m["username"] as? String)?.let { b.setUsername(it) }
        (m["credential"] as? String)?.let { b.setPassword(it) }
        return b.createIceServer()
    }

    private val observer = object : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) {
            if (ended) return
            listener?.onCandidate(mapOf("candidate" to candidate.sdp, "sdpMid" to candidate.sdpMid, "sdpMLineIndex" to candidate.sdpMLineIndex))
        }
        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
            if (!ended) listener?.onConnection(newState.name.lowercase())
        }
        override fun onSignalingChange(state: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
        override fun onAddStream(stream: MediaStream) {}
        override fun onRemoveStream(stream: MediaStream) {}
        override fun onDataChannel(channel: DataChannel) {}
        override fun onRenegotiationNeeded() {}
    }

    private val photoObserver = object : DataChannel.Observer {
        override fun onBufferedAmountChange(previous: Long) {}
        override fun onStateChange() {}
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary || ended) return
            val bytes = ByteArray(min(buffer.data.remaining(), 4096))
            buffer.data.get(bytes)
            listener?.onPhotoText(String(bytes, Charsets.UTF_8))
        }
    }

    private val recordErrors = object : JavaAudioDeviceModule.AudioRecordErrorCallback {
        override fun onWebRtcAudioRecordInitError(errorMessage: String?) { listener?.onError("no_audio") }
        override fun onWebRtcAudioRecordStartError(errorCode: JavaAudioDeviceModule.AudioRecordStartErrorCode?, errorMessage: String?) { listener?.onError("no_audio") }
        override fun onWebRtcAudioRecordError(errorMessage: String?) { listener?.onError("no_audio") }
    }

    private var level = 0f

    /** The microphone's loudness for the orb: 16-bit samples, peak, smoothed. */
    private fun meter(data: ByteArray) {
        var peak = 0
        var i = 0
        while (i + 1 < data.size) {
            val s = (data[i].toInt() and 0xff) or (data[i + 1].toInt() shl 8)
            peak = maxOf(peak, abs(s.toShort().toInt()))
            i += 2
        }
        level += (min(1f, peak / 12000f) - level) * 0.3f
        listener?.onLevel(level)
    }

    @Suppress("DEPRECATION")
    private fun routeToSpeaker(on: Boolean) {
        try {
            if (on) {
                oldMode = audio.mode
                audio.mode = AudioManager.MODE_IN_COMMUNICATION
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }?.let { audio.setCommunicationDevice(it) }
                } else {
                    audio.isSpeakerphoneOn = true
                }
            } else {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice() else audio.isSpeakerphoneOn = false
                audio.mode = oldMode
            }
        } catch (_: Exception) {
            // Routing is a nicety; the call itself goes on.
        }
    }

    private open class SdpAdapter : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(error: String?) {}
        override fun onSetFailure(error: String?) {}
    }

    companion object {
        @Volatile private var initialized = false

        @Synchronized
        fun ensureInitialized(context: Context) {
            if (initialized) return
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
            initialized = true
        }
    }
}
