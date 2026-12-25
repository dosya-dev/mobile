package dev.dosya.computertransfer

import android.content.ContentResolver
import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.util.Base64
import android.util.Size
import android.webkit.MimeTypeMap
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.InputStream

/** Every photo and video on the phone, as Android's own media index lists them. */
class PhoneLibrary(context: Context) : PhotoSource {
  private val resolver: ContentResolver = context.applicationContext.contentResolver
  private val files: Uri = MediaStore.Files.getContentUri("external")

  override fun all(): List<PhotoItem> {
    val type = MediaStore.Files.FileColumns.MEDIA_TYPE
    val out = ArrayList<PhotoItem>()
    val cursor = resolver.query(
      files,
      arrayOf(
        MediaStore.Files.FileColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE,
        TAKEN, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.MIME_TYPE,
      ),
      "$type IN (${MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE}, ${MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO})",
      null, null,
    ) ?: throw FileNotFoundException("no media index")
    cursor.use { c ->
      while (c.moveToNext()) {
        val size = c.getLong(2)
        // An entry whose file is gone or empty. There is nothing to send.
        if (size <= 0) continue
        val taken = c.getLong(3).takeIf { it > 0 } ?: c.getLong(4).takeIf { it > 0 }?.times(1000)
        out.add(PhotoItem(c.getLong(0), nameOf(c.getString(1), c.getString(5)), size, taken))
      }
    }
    out.sortByDescending { it.takenAt ?: 0 }
    return out
  }

  /** The computer goes by the ending, and an app may have saved a photo without one. */
  private fun nameOf(name: String?, mime: String?): String {
    val known = name?.takeIf { it.isNotBlank() } ?: "photo"
    if (known.substringAfterLast('.', "").length in 2..5) return known
    return MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)?.let { "$known.$it" } ?: known
  }

  private fun uriOf(item: PhotoItem) = ContentUris.withAppendedId(files, item.id)

  /**
   * The file as the camera wrote it. Android otherwise hands out photos
   * without their place, and may turn HEVC video into AVC on the way.
   */
  override fun open(item: PhotoItem): InputStream {
    val uri = uriOf(item)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      // Refused when only some photos are allowed, or the place is not.
      try { return read(MediaStore.setRequireOriginal(uri)) } catch (_: Exception) { }
    }
    return read(uri)
  }

  private fun read(uri: Uri): InputStream {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val original = Bundle().apply { putBoolean(MediaStore.EXTRA_ACCEPT_ORIGINAL_MEDIA_FORMAT, true) }
      return resolver.openTypedAssetFileDescriptor(uri, "*/*", original)?.createInputStream() ?: throw FileNotFoundException()
    }
    return resolver.openInputStream(uri) ?: throw FileNotFoundException()
  }

  override fun preview(item: PhotoItem): String? {
    val picture = runCatching { thumbnail(item) }.getOrNull() ?: return null
    val square = Bitmap.createBitmap(SIDE, SIDE, Bitmap.Config.RGB_565)
    val scale = maxOf(SIDE / picture.width.toFloat(), SIDE / picture.height.toFloat())
    Canvas(square).drawBitmap(picture, Matrix().apply {
      setScale(scale, scale)
      postTranslate((SIDE - picture.width * scale) / 2, (SIDE - picture.height * scale) / 2)
    }, null)
    val out = ByteArrayOutputStream()
    square.compress(Bitmap.CompressFormat.JPEG, 60, out)
    picture.recycle()
    square.recycle()
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  }

  @Suppress("DEPRECATION")
  private fun thumbnail(item: PhotoItem): Bitmap? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return resolver.loadThumbnail(uriOf(item), Size(SIDE * 2, SIDE * 2), null)
    return MediaStore.Images.Thumbnails.getThumbnail(resolver, item.id, MediaStore.Images.Thumbnails.MINI_KIND, null)
      ?: MediaStore.Video.Thumbnails.getThumbnail(resolver, item.id, MediaStore.Video.Thumbnails.MINI_KIND, null)
  }

  private companion object {
    const val SIDE = 144
    /** MediaColumns.DATE_TAKEN, which has a name there only since Android 10. */
    const val TAKEN = "datetaken"
  }
}
