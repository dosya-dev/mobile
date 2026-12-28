package dev.dosya.backupservice

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.io.RandomAccessFile

/**
 * The phone's library, read the way expo-media-library does: the same table,
 * the same ids, and the file by its path.
 */
internal class MediaStoreSource(private val context: Context) : MediaSource {

  override fun list(selection: String, limit: Int, look: Look): List<MediaItem> {
    val items = ArrayList<MediaItem>()
    // No LIMIT in the sort order: newer Androids refuse it.
    context.contentResolver.query(FILES, LIST_COLUMNS, selection, null, "${look.column} ASC, ${MediaStore.MediaColumns._ID} ASC")?.use {
      while (items.size < limit && it.moveToNext()) {
        items.add(MediaItem(it.getLong(0).toString(), it.getString(1) ?: "", it.getLong(2), it.getLong(3), it.getString(4), it.getLong(5) * 1000))
      }
    }
    return items
  }

  override fun file(id: String): MediaFile? {
    val rowId = id.toLongOrNull() ?: return null
    val selection = "${MediaStore.MediaColumns._ID} = ?"
    return context.contentResolver.query(FILES, FILE_COLUMNS, selection, arrayOf(rowId.toString()), null)?.use {
      if (!it.moveToFirst()) return@use null
      val isVideo = it.getInt(1) == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
      val path = it.getString(0)
      if (path != null && File(path).canRead()) PathFile(File(path), isVideo) else original(rowId, isVideo)
    }
  }

  /**
   * By its content address, for a path that cannot be read. Only as the
   * original: Android otherwise leaves out where a photo was taken, and the
   * backup would be a different file from the one on the phone.
   */
  private fun original(id: Long, isVideo: Boolean): MediaFile? {
    val table = if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    val uri = ContentUris.withAppendedId(table, id)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ContentFile(uri, isVideo)
    if (!granted(Manifest.permission.ACCESS_MEDIA_LOCATION)) return null
    return ContentFile(MediaStore.setRequireOriginal(uri), isVideo)
  }

  /**
   * Whether all of the library can be read. With access to a few selected
   * photos the others look deleted, and would be charged for it.
   */
  fun canReadAll(mediaTypes: List<String>): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return granted(Manifest.permission.READ_EXTERNAL_STORAGE)
    return ("photo" !in mediaTypes || granted(Manifest.permission.READ_MEDIA_IMAGES)) &&
      ("video" !in mediaTypes || granted(Manifest.permission.READ_MEDIA_VIDEO))
  }

  private fun granted(permission: String): Boolean =
    context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private class PathFile(private val file: File, override val isVideo: Boolean) : MediaFile {
    override fun size(): Long = if (file.canRead()) file.length() else -1L

    override fun read(position: Long, length: Int): ByteArray = RandomAccessFile(file, "r").use {
      it.seek(position)
      readFully(length) { buffer, at, left -> it.read(buffer, at, left) }
    }

    override fun open(): InputStream = FileInputStream(file)
  }

  private inner class ContentFile(private val uri: Uri, override val isVideo: Boolean) : MediaFile {
    override fun size(): Long = try {
      descriptor().use { it.statSize }
    } catch (_: Exception) {
      -1L
    }

    override fun read(position: Long, length: Int): ByteArray =
      ParcelFileDescriptor.AutoCloseInputStream(descriptor()).use { stream ->
        stream.channel.position(position)
        readFully(length) { buffer, at, left -> stream.read(buffer, at, left) }
      }

    override fun open(): InputStream = ParcelFileDescriptor.AutoCloseInputStream(descriptor())

    private fun descriptor(): ParcelFileDescriptor =
      context.contentResolver.openFileDescriptor(uri, "r") ?: throw java.io.IOException("No file behind $uri")
  }

  private companion object {
    val FILES: Uri = MediaStore.Files.getContentUri("external")
    const val TAKEN = MediaStore.Images.Media.DATE_TAKEN
    val LIST_COLUMNS = arrayOf(
      MediaStore.MediaColumns._ID,
      MediaStore.MediaColumns.DISPLAY_NAME,
      MediaStore.MediaColumns.SIZE,
      TAKEN,
      MediaStore.MediaColumns.MIME_TYPE,
      MediaStore.MediaColumns.DATE_ADDED,
    )

    @Suppress("DEPRECATION")
    val FILE_COLUMNS = arrayOf(MediaStore.MediaColumns.DATA, MediaStore.Files.FileColumns.MEDIA_TYPE)

    /** One read may stop short of what was asked for. */
    inline fun readFully(length: Int, read: (ByteArray, Int, Int) -> Int): ByteArray {
      val buffer = ByteArray(length)
      var filled = 0
      while (filled < length) {
        val n = read(buffer, filled, length - filled)
        if (n < 0) break
        filled += n
      }
      return if (filled == length) buffer else buffer.copyOf(filled)
    }
  }
}
