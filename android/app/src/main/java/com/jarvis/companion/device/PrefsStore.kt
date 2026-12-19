package com.jarvis.companion.device

import android.content.Context
import com.jarvis.companion.protocol.KeyValueStore

/**
 * Small values the app keeps (the request counter, the PCs it is linked to, the chosen PC, the
 * account server's address). Nothing secret: the sign-in's refresh token goes through
 * [SecretBox] first, and the device key never leaves the Android Keystore. Backup is off in the
 * manifest, so none of this is copied off the phone.
 */
class PrefsStore(context: Context, name: String = "jarvis") : KeyValueStore {
    private val prefs = context.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE)

    override fun get(key: String): String? = prefs.getString(key, null)

    override fun put(key: String, value: String?) {
        // commit(): the counter must be on disk before the request that used it goes out.
        prefs.edit().apply { if (value == null) remove(key) else putString(key, value) }.commit()
    }
}
