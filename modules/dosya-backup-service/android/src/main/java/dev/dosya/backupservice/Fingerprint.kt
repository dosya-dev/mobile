package dev.dosya.backupservice

import java.security.MessageDigest
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * The same value as computeFingerprint in src/backup/fingerprint.ts, by which
 * the server knows a file it already has. FingerprintTest compares the two.
 */
internal object Fingerprint {
  const val CHUNK = 64 * 1024

  /** [read] gives the bytes at a position, fewer only at the end of the file. */
  @OptIn(ExperimentalEncodingApi::class)
  fun of(size: Long, read: (position: Long, length: Int) -> ByteArray): String {
    val head = Base64.Default.encode(read(0L, CHUNK))
    val tail = Base64.Default.encode(read((size - CHUNK).coerceAtLeast(0L), CHUNK))
    val digest = MessageDigest.getInstance("SHA-256").digest("$size:$head:$tail".toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { HEX[(it.toInt() shr 4) and 15].toString() + HEX[it.toInt() and 15] }
  }

  private const val HEX = "0123456789abcdef"
}
