package dev.dosya.backupservice

/**
 * Whether a photo carries a video behind the picture. The same reading as
 * parseMotionPhotoOffset in src/backup/motionPhoto.ts, which takes the video
 * out; MotionPhotoTest runs both on the same headers.
 */
internal object MotionPhoto {
  /** MOTION_PHOTO_HEADER_BYTES in motionPhoto.ts. */
  const val HEADER_BYTES = 256 * 1024

  private const val XMP_NS = "http://ns.adobe.com/xap/1.0/\u0000"
  private val LEGACY_OFFSET = Regex("GCamera:MicroVideoOffset=\"(\\d+)\"")
  private val ITEM = Regex("<Container:Item\\b[^>]*>")
  private val LENGTH = Regex("Item:Length=\"(\\d+)\"")
  private val PADDING = Regex("Item:Padding=\"(\\d+)\"")

  /** Where the video begins, in bytes from the end of the file. Null when there is none. */
  fun offset(header: ByteArray): Long? {
    if (header.size < 4 || header.at(0) != 0xff || header.at(1) != 0xd8) return null
    val xmp = xmp(header) ?: return null
    LEGACY_OFFSET.find(xmp)?.let { return positive(it.number()) }
    val item = ITEM.findAll(xmp).firstOrNull { it.value.contains("Item:Semantic=\"MotionPhoto\"") }?.value ?: return null
    val length = LENGTH.find(item) ?: return null
    return positive(length.number() + (PADDING.find(item)?.number() ?: 0.0))
  }

  /** The first APP1 segment with the XMP namespace. */
  private fun xmp(bytes: ByteArray): String? {
    var i = 2
    while (i + 4 <= bytes.size) {
      if (bytes.at(i) != 0xff) return null
      val marker = bytes.at(i + 1)
      // The picture itself begins, or the file is over.
      if (marker == 0xda || marker == 0xd9) return null
      val length = (bytes.at(i + 2) shl 8) or bytes.at(i + 3)
      val start = i + 4
      val end = i + 2 + length
      if (length < 2 || end > bytes.size) return null
      if (marker == 0xe1 && end - start > XMP_NS.length) {
        val segment = String(bytes, start, end - start, Charsets.ISO_8859_1)
        if (segment.startsWith(XMP_NS)) return segment.substring(XMP_NS.length)
      }
      i = end
    }
    return null
  }

  private fun ByteArray.at(i: Int): Int = this[i].toInt() and 0xff

  // As the app reads it: any number of digits.
  private fun MatchResult.number(): Double = groupValues[1].toDouble()

  private fun positive(n: Double): Long? = if (n.isFinite() && n > 0) n.toLong() else null
}
