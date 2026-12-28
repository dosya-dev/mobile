package dev.dosya.backupservice

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The worker config on disk, encrypted under a key that never leaves the
 * Android Keystore (as KeystoreSessionStore in modules/dosya-files-provider).
 * What cannot be decrypted, on a phone restored from a backup for one, counts
 * as no config. Nothing is ever stored in the clear.
 */
internal class WorkerConfigStore private constructor(context: Context) : BlobStore {
  private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  override fun read(): String? {
    val blob = prefs.getString(KEY, null) ?: return null
    return try {
      val raw = Base64.decode(blob, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(TRANSFORM)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, raw, 0, IV_BYTES))
      String(cipher.doFinal(raw, IV_BYTES, raw.size - IV_BYTES), Charsets.UTF_8)
    } catch (e: Exception) {
      Log.w(TAG, "worker config unreadable: ${e.message}")
      null
    }
  }

  override fun write(value: String): Boolean = try {
    val cipher = Cipher.getInstance(TRANSFORM)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val body = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    // commit, not apply: a renewed session is used right after this, and the
    // server has already given up the one before it.
    prefs.edit().putString(KEY, Base64.encodeToString(cipher.iv + body, Base64.NO_WRAP)).commit()
  } catch (e: Exception) {
    Log.w(TAG, "worker config not stored: ${e.message}")
    false
  }

  override fun clear(): Boolean = prefs.edit().remove(KEY).commit()

  private fun key(): SecretKey {
    val keys = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (keys.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }

  companion object {
    private const val TAG = "DosyaBackupWork"
    private const val PREFS = "dosya-backup-worker-config"
    private const val KEY = "config"
    private const val ALIAS = "dosya-backup-worker"
    private const val KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128

    @Volatile private var vault: ConfigVault? = null

    /** One for the process: the worker and the module share its lock. */
    fun vault(context: Context): ConfigVault = vault ?: synchronized(this) {
      vault ?: ConfigVault(WorkerConfigStore(context.applicationContext)).also { vault = it }
    }
  }
}
