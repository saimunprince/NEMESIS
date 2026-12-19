package com.jarvis.companion.device

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.jarvis.companion.protocol.DeviceProtocol
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts small secrets (the sign-in's refresh token) with an AES-256-GCM key kept in the
 * Android Keystore, before they are written to the app's preferences. If the key is gone (the
 * app's data was restored to another phone, a security change), opening fails and the user
 * signs in again: nothing is kept in plain text instead.
 */
class SecretBox(private val alias: String = "jarvis-secret-box-v1") {
    private val keyStore: KeyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    private fun key(): SecretKey {
        (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    /** "v1.<iv>.<ciphertext>", base64url. */
    fun seal(plain: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val out = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return "v1." + DeviceProtocol.b64url(cipher.iv) + "." + DeviceProtocol.b64url(out)
    }

    /** The secret, or null when it cannot be opened. */
    fun open(sealed: String?): String? {
        val parts = sealed?.split('.') ?: return null
        if (parts.size != 3 || parts[0] != "v1") return null
        return try {
            val key = keyStore.getKey(alias, null) as? SecretKey ?: return null
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, DeviceProtocol.fromB64url(parts[1])))
            String(cipher.doFinal(DeviceProtocol.fromB64url(parts[2])), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }
}
