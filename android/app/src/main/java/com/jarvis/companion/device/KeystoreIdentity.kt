package com.jarvis.companion.device

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import com.jarvis.companion.core.DeviceIdentity
import com.jarvis.companion.core.IdentityStore
import com.jarvis.companion.protocol.DeviceKey
import com.jarvis.companion.protocol.DeviceProtocol
import com.jarvis.companion.protocol.KeyValueStore
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * This phone's device key (docs/DEVICE_PROTOCOL.md section 2): ECDSA P-256 made inside the
 * Android Keystore. The private half cannot be read out of it; the app only asks it to sign.
 * The device id (16 random bytes) is kept next to it in the app's preferences.
 */
class KeystoreIdentity(private val store: KeyValueStore) : IdentityStore {
    private val keyStore: KeyStore by lazy { KeyStore.getInstance(PROVIDER).apply { load(null) } }

    override fun load(): DeviceIdentity? {
        val id = store.get(ID_KEY)?.takeIf { DeviceProtocol.isId22(it) } ?: return null
        val key = keyStore.getKey(ALIAS, null) as? PrivateKey ?: return null
        val cert = keyStore.getCertificate(ALIAS) ?: return null
        return DeviceIdentity(id, KeystoreKey(key, cert.publicKey.encoded))
    }

    override fun create(): DeviceIdentity {
        if (keyStore.containsAlias(ALIAS)) keyStore.deleteEntry(ALIAS)
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER)
        gen.initialize(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .build(),
        )
        val pair = gen.generateKeyPair()
        val id = DeviceProtocol.randomId()
        store.put(ID_KEY, id)
        return DeviceIdentity(id, KeystoreKey(pair.private, pair.public.encoded))
    }

    /** Where the key lives, as the Keystore reports it: "strongbox", "tee", "software" or "unknown". */
    fun keyLocation(): String = try {
        val key = keyStore.getKey(ALIAS, null) as? PrivateKey
        if (key == null) {
            "none"
        } else {
            val info = KeyFactory.getInstance(key.algorithm, PROVIDER).getKeySpec(key, KeyInfo::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                when (info.securityLevel) {
                    KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
                    KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "tee"
                    KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
                    else -> "unknown"
                }
            } else {
                @Suppress("DEPRECATION")
                if (info.isInsideSecureHardware) "tee" else "software"
            }
        }
    } catch (_: Exception) {
        "unknown"
    }

    /** Removes the key and the id (sign-out keeps them; this is "forget this phone's key"). */
    fun delete() {
        try {
            if (keyStore.containsAlias(ALIAS)) keyStore.deleteEntry(ALIAS)
        } catch (_: Exception) {
        }
        store.put(ID_KEY, null)
    }

    private class KeystoreKey(private val key: PrivateKey, override val publicKeySpki: ByteArray) : DeviceKey {
        // DER signatures; DeviceProtocol turns them into the 64-byte form the PC prefers.
        override fun sign(data: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run {
            initSign(key)
            update(data)
            sign()
        }
    }

    companion object {
        private const val PROVIDER = "AndroidKeyStore"
        private const val ALIAS = "jarvis-device-key-v1"
        const val ID_KEY = "device.id"
    }
}
