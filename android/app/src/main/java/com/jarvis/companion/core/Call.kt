package com.jarvis.companion.core

/**
 * The phone's half of a Jarvis call (WebRTC), as the phone page makes it: one audio line both
 * ways (the phone's microphone becomes Jarvis's ears on the PC, Jarvis's voice comes back) and a
 * data channel "jarvis-photo" for photos. The real one is [com.jarvis.companion.device.WebRtcCall];
 * the controller only drives this interface, so its signalling is tested with a fake.
 *
 * The microphone is used only while a call the user started is on, and only after the user
 * granted the permission at that moment (MainActivity asks). Nothing here runs in the background.
 */
interface CallEngine {
    /** Builds the connection and its offer; the offer arrives through [Listener.onOffer]. */
    fun start(iceServers: List<Map<String, Any?>>, listener: Listener)

    fun setAnswer(sdp: String)

    fun addCandidates(candidates: List<Map<String, Any?>>)

    fun setMuted(muted: Boolean)

    /** True when the photo line is open. */
    fun photoReady(): Boolean

    /** Sends one data-channel text frame. False when the line is not open. */
    fun sendText(text: String): Boolean

    /** Sends one data-channel binary frame. False when the line is not open. */
    fun sendBytes(bytes: ByteArray): Boolean

    /** Bytes queued on the photo line and not yet sent. */
    fun buffered(): Long

    /** Ends the call and lets go of the microphone. Safe to call twice. */
    fun end()

    interface Listener {
        fun onOffer(sdp: String)

        fun onCandidate(candidate: Map<String, Any?>)

        /** "connected", "failed", "closed", ... (RTCPeerConnectionState names, lower case). */
        fun onConnection(state: String)

        /** A text frame on the photo line (the PC's acks). */
        fun onPhotoText(text: String)

        /** How loud the call is now, 0..1 (drives the orb), or nothing when unknown. */
        fun onLevel(level: Float) {}

        /** The engine could not start (no microphone, no audio device). */
        fun onError(code: String)
    }
}

object CallWire {
    const val PHOTO_CHANNEL = "jarvis-photo"
    const val PHOTO_MAX_BYTES = 3 * 1024 * 1024
    const val PHOTO_CHUNK = 16 * 1024

    /** Waits while this much is queued on the photo line (the page's value). */
    const val PHOTO_HIGH_WATER = 512 * 1024L

    /** Opus at 64 kbit/s, in-band repair data, no silence cut out: the page's and the PC's settings. */
    fun tuneVoice(sdp: String): String {
        val opus = Regex("a=rtpmap:(\\d+) opus/48000[^\\r\\n]*", RegexOption.IGNORE_CASE).find(sdp) ?: return sdp
        val pt = opus.groupValues[1]
        val want = linkedMapOf("maxaveragebitrate" to "64000", "useinbandfec" to "1", "usedtx" to "0", "stereo" to "0")
        val line = Regex("a=fmtp:$pt ([^\\r\\n]*)").find(sdp)
        if (line == null) {
            return sdp.replaceFirst(opus.value, opus.value + "\r\na=fmtp:$pt " + want.entries.joinToString(";") { "${it.key}=${it.value}" })
        }
        val have = LinkedHashMap<String, String?>()
        for (part in line.groupValues[1].split(';').map { it.trim() }.filter { it.isNotEmpty() }) {
            val eq = part.indexOf('=')
            if (eq < 0) have[part] = null else have[part.substring(0, eq)] = part.substring(eq + 1)
        }
        for ((k, v) in want) have[k] = v
        return sdp.replaceFirst(line.value, "a=fmtp:$pt " + have.entries.joinToString(";") { if (it.value == null) it.key else "${it.key}=${it.value}" })
    }

    /** Why the PC refused a photo (its ack's reason), in the page's words' order. */
    val PHOTO_REASONS = setOf("busy", "bad_image", "too_large", "timeout", "no_voice", "not_permitted")
}
