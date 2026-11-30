package com.awaaz.app.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.awaaz.app.util.AwaazLog
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Keystore-backed storage for the few secrets Awaaz holds on the device
 * (currently the Azure OpenAI API key).
 *
 * Values are encrypted with an AES-256-GCM key that lives in the Android Keystore and
 * never leaves it; only the ciphertext is written to `SharedPreferences`. Hardware-backed
 * where the device supports it.
 *
 * This deliberately does not use `androidx.security:security-crypto`
 * (deprecated upstream) — see DECISIONS.md. The threat model and its limits — a rooted
 * device can still reach the plaintext at runtime — are documented in SECURITY.md.
 */
object SecureStore {

  private const val PREFS_NAME = "awaaz_secure_store"
  private const val KEY_ALIAS = "awaaz_secret_key_v1"
  private const val KEYSTORE_TYPE = "AndroidKeyStore"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_TAG_BITS = 128
  private const val IV_LENGTH = 12

  /** Stores [value] under [key], encrypted. Returns false if encryption was unavailable. */
  fun put(context: Context, key: String, value: String): Boolean =
      try {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val packed = cipher.iv + ciphertext
        prefs(context)
            .edit()
            .putString(key, Base64.encodeToString(packed, Base64.NO_WRAP))
            .commit()
      } catch (t: Throwable) {
        AwaazLog.e("SecureStore.put failed for key=$key", t)
        false
      }

  /** Returns the decrypted value for [key], or null when absent or undecryptable. */
  fun get(context: Context, key: String): String? {
    val stored = prefs(context).getString(key, null) ?: return null
    return try {
      val packed = Base64.decode(stored, Base64.NO_WRAP)
      val iv = packed.copyOfRange(0, IV_LENGTH)
      val ciphertext = packed.copyOfRange(IV_LENGTH, packed.size)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
      String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    } catch (t: Throwable) {
      // Typically means the Keystore key was invalidated (restore to a new device,
      // lock-screen change). Drop the unreadable value so the user can re-enter it.
      AwaazLog.w("SecureStore.get failed for key=$key; clearing entry")
      delete(context, key)
      null
    }
  }

  /** Removes the value stored under [key]. */
  fun delete(context: Context, key: String): Boolean =
      prefs(context).edit().remove(key).commit()

  /** True when a value is present for [key], without decrypting it. */
  fun has(context: Context, key: String): Boolean = prefs(context).contains(key)

  private fun prefs(context: Context) =
      context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun secretKey(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE_TYPE).apply { load(null) }
    (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let {
      return it.secretKey
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_TYPE)
    generator.init(
        KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            // No user-authentication requirement: the agent runs while the user is in
            // other apps and must be able to reach the key without a prompt.
            .setUserAuthenticationRequired(false)
            .build())
    return generator.generateKey()
  }
}
