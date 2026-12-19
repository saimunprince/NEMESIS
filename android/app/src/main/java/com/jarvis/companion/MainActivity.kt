package com.jarvis.companion

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.jarvis.companion.device.Dictation
import com.jarvis.companion.device.PhotoShrink
import com.jarvis.companion.ui.Actions
import com.jarvis.companion.ui.DictationView
import com.jarvis.companion.ui.JarvisTheme
import com.jarvis.companion.ui.MainScreen
import com.jarvis.companion.ui.Palette
import com.jarvis.companion.ui.SetupScreen
import com.jarvis.companion.ui.SignInScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The one screen of the app. Here, and only here, the app asks Android for things: the
 * microphone (at the moment the user taps Call or Speak), the system photo picker, and the Play
 * services QR scanner (its own screen; this app gets only the text and needs no camera permission).
 *
 * The microphone never runs in the background: when the app leaves the screen, a call is hung up
 * and dictation stops.
 */
class MainActivity : ComponentActivity() {
    private val model: AppModel by viewModels()
    private var dictation: Dictation? = null
    private var dictationView by mutableStateOf(DictationView())
    private var preparingPhoto by mutableStateOf(false)
    private var afterMic: ((Boolean) -> Unit)? = null

    /** The system photo picker is open over this screen (the call stays on while the user picks). */
    private var picking = false
    private val handler = Handler(Looper.getMainLooper())
    private val hangUpIfGone = Runnable {
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) && model.link.state.value.call != null) model.link.hangUp()
    }

    private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val next = afterMic
        afterMic = null
        next?.invoke(granted)
    }

    private val photoPicker = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        picking = false
        if (uri != null) sendPhoto(uri)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val actions = object : Actions {
            override fun call() = withMic { granted ->
                if (granted) model.link.startCall(model.iceServers()) else model.link.notice("mic_needed")
            }
            override fun pickPhoto() {
                picking = true
                photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            }
            override fun dictate() = toggleDictation()
            override fun reconnect() = model.reconnect()
            override fun signOut() {
                dictation?.stop()
                model.signOut()
            }
        }
        setContent {
            JarvisTheme {
                val account by model.account.collectAsStateWithLifecycle()
                val state by model.link.state.collectAsStateWithLifecycle()
                Box(Modifier.fillMaxSize().background(Palette.Night)) {
                    when {
                        account.server == null -> Box(Modifier.statusBarsPadding()) {
                            SetupScreen(account, model::useLink, model::useManual, ::scan)
                        }
                        !account.signedIn -> Box(Modifier.statusBarsPadding()) {
                            SignInScreen(account, model::signIn, model::confirmServer, model::changeServer)
                        }
                        else -> MainScreen(
                            state = state,
                            account = account,
                            link = model.link,
                            actions = actions,
                            dictation = dictationView,
                            onDraft = { dictationView = dictationView.copy(text = it) },
                            keyLocation = remember(state.deviceId) { model.identity.keyLocation() },
                            preparingPhoto = preparingPhoto,
                            phoneName = model.phoneName(),
                        )
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // Back from the PC after "Codes match": a session tells whether the link went through.
        model.link.checkLink()
    }

    override fun onStart() {
        super.onStart()
        handler.removeCallbacks(hangUpIfGone)
    }

    override fun onStop() {
        super.onStop()
        // No background microphone: leaving the screen ends the call and the dictation. The one
        // exception is this app's own photo picker, which covers the screen while the user picks
        // a photo for the call; if the user does not come back within PICKER_GRACE_MS, the call
        // ends then. (Android itself gives an app in the background silence, not the microphone.)
        if (!isChangingConfigurations) {
            if (picking) {
                handler.postDelayed(hangUpIfGone, PICKER_GRACE_MS)
            } else if (model.link.state.value.call != null) {
                model.link.hangUp()
            }
            dictation?.stop()
            dictationView = dictationView.copy(listening = false)
        }
    }

    private fun withMic(then: (Boolean) -> Unit) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return then(true)
        afterMic = then
        micPermission.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun toggleDictation() {
        if (dictationView.listening) {
            dictation?.stop()
            dictationView = dictationView.copy(listening = false)
            return
        }
        withMic { granted ->
            if (!granted) {
                dictationView = dictationView.copy(error = "no_permission")
                return@withMic
            }
            val d = dictation ?: Dictation(
                this,
                onText = { text, _ -> dictationView = dictationView.copy(text = text) },
                onState = { listening, error -> dictationView = dictationView.copy(listening = listening, error = error) },
            ).also { dictation = it }
            dictationView = dictationView.copy(error = null)
            d.start(resources.configuration.locales[0]?.toLanguageTag())
        }
    }

    private fun scan(onText: (String) -> Unit) {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { code -> code.rawValue?.takeIf { it.length <= 2000 }?.let(onText) }
            .addOnFailureListener { model.scanFailed() }
    }

    private fun sendPhoto(uri: Uri) {
        if (preparingPhoto) return
        preparingPhoto = true
        lifecycleScope.launch {
            val bytes = withContext(Dispatchers.IO) { PhotoShrink.jpeg(contentResolver, uri) }
            preparingPhoto = false
            if (bytes == null) model.link.notice("photo_unreadable") else model.link.sendPhoto(bytes)
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(hangUpIfGone)
        dictation?.stop()
        super.onDestroy()
    }

    companion object {
        /** First value, not measured: how long a call waits for the user to come back from the photo picker. */
        const val PICKER_GRACE_MS = 120_000L
    }
}
