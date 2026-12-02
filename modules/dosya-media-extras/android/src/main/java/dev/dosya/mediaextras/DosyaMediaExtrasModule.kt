package dev.dosya.mediaextras

import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * Motion Photo tail copy. All the parsing happens in JS (src/backup/motionPhoto.ts);
 * this only streams the last `tailBytes` of a file or content URI into a target
 * path, so the JS side never holds a multi-megabyte base64 string.
 */
class DosyaMediaExtrasModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DosyaMediaExtras")

    AsyncFunction("copyTail") { sourceUri: String, tailBytes: Double, targetPath: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val uri = Uri.parse(sourceUri)
      val tail = tailBytes.toLong()
      if (tail <= 0) return@AsyncFunction false
      val input = context.contentResolver.openInputStream(uri) ?: return@AsyncFunction false
      input.use { stream ->
        // available() is only a lower bound for a content:// stream (it does not
        // report the provider's true remaining size); the target.length() == tail
        // check below refuses a copy that came up short instead of trusting this.
        val total = if (uri.scheme == "file") File(uri.path!!).length() else stream.available().toLong()
        if (total <= tail) return@AsyncFunction false
        var toSkip = total - tail
        while (toSkip > 0) {
          val skipped = stream.skip(toSkip)
          if (skipped <= 0) return@AsyncFunction false
          toSkip -= skipped
        }
        val target = File(targetPath)
        target.parentFile?.mkdirs()
        FileOutputStream(target).use { out -> stream.copyTo(out) }
        return@AsyncFunction target.length() == tail
      }
    }

    // One part of a multipart upload: `length` bytes from `position`, copied
    // into a file the upload task can send. The bytes go stream to stream
    // through one small buffer. The JS path this replaces read the part as a
    // base64 string, carried it to JavaScript and wrote it back: about 90 MB
    // of extra memory per 10 MB part on a Galaxy A06, and with three uploads
    // at once enough to hit the 256 MB Java heap limit (Sentry REACT-NATIVE-D).
    // False means "not copied": the caller falls back to the old path.
    AsyncFunction("copyRange") { sourceUri: String, position: Double, length: Double, targetPath: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val uri = Uri.parse(sourceUri)
      val start = position.toLong()
      val want = length.toLong()
      if (start < 0 || want <= 0) return@AsyncFunction false
      val input = (if (uri.scheme == "file") FileInputStream(File(uri.path!!)) else context.contentResolver.openInputStream(uri))
        ?: return@AsyncFunction false
      input.use { stream ->
        var toSkip = start
        while (toSkip > 0) {
          val skipped = stream.skip(toSkip)
          if (skipped <= 0) return@AsyncFunction false
          toSkip -= skipped
        }
        val target = File(targetPath)
        target.parentFile?.mkdirs()
        val buffer = ByteArray(256 * 1024)
        var left = want
        FileOutputStream(target).use { out ->
          while (left > 0) {
            val read = stream.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
            if (read <= 0) break
            out.write(buffer, 0, read)
            left -= read
          }
        }
        // A short copy would upload a truncated part under a full part's number.
        if (left != 0L) {
          target.delete()
          return@AsyncFunction false
        }
        return@AsyncFunction true
      }
    }
  }
}
