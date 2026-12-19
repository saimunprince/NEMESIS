package com.jarvis.companion.device

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Typing by voice with Android's own SpeechRecognizer: one phrase per tap, only while the user
 * holds the screen (MainActivity asks for the microphone permission at that moment and stops
 * this when the app leaves the screen). The words go into the message box for the user to read
 * before sending; nothing is sent by this class. Which speech service runs, and whether it works
 * offline, is the phone's choice (the system's recognizer).
 */
class Dictation(context: Context, private val onText: (partial: String, final: Boolean) -> Unit, private val onState: (listening: Boolean, error: String?) -> Unit) {
    private val app = context.applicationContext
    private var recognizer: SpeechRecognizer? = null

    fun available(): Boolean = SpeechRecognizer.isRecognitionAvailable(app)

    fun start(languageTag: String?) {
        stop()
        if (!available()) return onState(false, "unavailable")
        val r = SpeechRecognizer.createSpeechRecognizer(app)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = onState(true, null)
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                onState(false, ERRORS[error] ?: "failed")
                release()
            }
            override fun onResults(results: Bundle?) {
                results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { onText(it, true) }
                onState(false, null)
                release()
            }
            override fun onPartialResults(partial: Bundle?) {
                partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { onText(it, false) }
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            if (languageTag != null) putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
        }
        r.startListening(intent)
    }

    fun stop() {
        recognizer?.let {
            try {
                it.cancel()
            } catch (_: Exception) {
            }
        }
        release()
    }

    private fun release() {
        recognizer?.let {
            try {
                it.destroy()
            } catch (_: Exception) {
            }
        }
        recognizer = null
    }

    companion object {
        private val ERRORS = mapOf(
            SpeechRecognizer.ERROR_NO_MATCH to "no_match",
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT to "no_match",
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS to "no_permission",
            SpeechRecognizer.ERROR_NETWORK to "offline",
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT to "offline",
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY to "busy",
        )
    }
}
