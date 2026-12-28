package dev.dosya.backupservice

import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

/** Where a photo goes and what it is sent as: folders.ts and mime.ts in src/backup. */
internal object BackupPath {
  /**
   * The full path from the workspace's root. By the phone's own time zone, so
   * that a photo is filed under the month it was taken in. Always the
   * Gregorian calendar and ASCII digits, whatever the phone's language.
   */
  fun folder(deviceFolderName: String, createdAtS: Long, zone: TimeZone = TimeZone.getDefault()): String {
    val date = GregorianCalendar(zone, Locale.ROOT).apply { timeInMillis = createdAtS * 1000 }
    val year = date.get(Calendar.YEAR).toString()
    val month = (date.get(Calendar.MONTH) + 1).toString().padStart(2, '0')
    return "Mobile Backup/$deviceFolderName/Camera Roll/$year/$month"
  }

  private val MIME_BY_EXT = mapOf(
    "jpg" to "image/jpeg",
    "jpeg" to "image/jpeg",
    "png" to "image/png",
    "gif" to "image/gif",
    "webp" to "image/webp",
    "bmp" to "image/bmp",
    "tiff" to "image/tiff",
    "tif" to "image/tiff",
    "avif" to "image/avif",
    "heic" to "image/heic",
    "heif" to "image/heif",
    "dng" to "image/x-adobe-dng",
    "mp4" to "video/mp4",
    "m4v" to "video/mp4",
    "webm" to "video/webm",
    "mov" to "video/quicktime",
    "avi" to "video/x-msvideo",
    "mkv" to "video/x-matroska",
    "3gp" to "video/3gpp",
  )

  fun mime(filename: String, isVideo: Boolean): String {
    val base = filename.substringAfterLast('/')
    val dot = base.lastIndexOf('.')
    val ext = if (dot > 0) base.substring(dot + 1).lowercase(Locale.ROOT) else ""
    return MIME_BY_EXT[ext] ?: if (isVideo) "video/mp4" else "image/jpeg"
  }
}
