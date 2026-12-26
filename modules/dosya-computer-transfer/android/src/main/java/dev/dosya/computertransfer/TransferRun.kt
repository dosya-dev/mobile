package dev.dosya.computertransfer

import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.util.ArrayDeque
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/** One photo or video to send. */
class PhotoItem(val id: Long, val fileName: String, val size: Long, val takenAt: Long?) {
  /**
   * Android edits a photo in place: same id, other bytes. The size tells the
   * edit from what the computer has, and is not moved by marking a favourite
   * the way the modification date is.
   */
  val key: JSONObject get() = JSONObject().put("id", "media:$id").put("kind", "original").put("rev", size.toString())
  val meta: JSONObject get() = key.put("name", fileName).put("fileName", fileName).apply { if (takenAt != null) put("takenAt", takenAt) }
}

/** The phone's side of a run, apart from Android so that it can be tested without a phone. */
interface PhotoSource {
  /** Newest first. */
  fun all(): List<PhotoItem>
  fun open(item: PhotoItem): InputStream
  /** Base64 of a small JPEG, or null. */
  fun preview(item: PhotoItem): String?
}

/**
 * Sends the whole library, or what the computer does not have of it yet.
 *
 * One thread asks the computer which files are new; a few others send them,
 * each over its own connection. Same as ios/TransferRun.swift.
 */
class TransferRun(
  private val token: String,
  private val photos: PhotoSource,
  private val connect: (timeoutMs: Int) -> ComputerLine,
  private val senders: Int = 4,
  /** Gets every line that is whole after its last use. */
  private val release: (ComputerLine) -> Unit = { it.close() },
  private val report: (Map<String, Any?>) -> Unit,
) {
  private val lock = Any()
  private val waiting = ArrayDeque<PhotoItem>()
  private val lines = HashSet<ComputerLine>()
  private var planned = false
  private var files = 0
  private var bytes = 0L
  private var filesDone = 0
  private var bytesDone = 0L
  private var already = 0
  private var failed = 0
  private var takenAt: Long? = null
  private var stop: TransferError? = null
  private var lastReport = 0L
  private val started = System.nanoTime()
  @Volatile private var cancelled = false

  /** Ends the run from any thread. */
  fun cancel() {
    cancelled = true
    synchronized(lock) { lines.toList() }.forEach { it.close() }
  }

  /** Returns the final figures. `outcome`: done, cancelled, disconnected, disk_full, not_paired. */
  fun run(): Map<String, Any?> {
    val pool = Executors.newCachedThreadPool { Thread(it, "dosya-computer-transfer").apply { isDaemon = true } }
    val watch = Executors.newSingleThreadScheduledExecutor { Thread(it, "dosya-computer-watch").apply { isDaemon = true } }
    try {
      // A computer that went to sleep does not hang up. Without this a write waits for many minutes.
      watch.scheduleWithFixedDelay({
        val now = System.nanoTime()
        synchronized(lock) { lines.toList() }.filter { now - it.lastMoved > SILENCE_NS }.forEach { it.close() }
      }, 5, 5, TimeUnit.SECONDS)
      val work = listOf(pool.submit { plan() }) + List(senders) { pool.submit { sendLoop(pool) } }
      work.forEach { it.get() }
    } finally {
      watch.shutdownNow()
      pool.shutdownNow()
    }
    val why = synchronized(lock) { stop }
    val outcome = when {
      why is TransferError.Refused && why.status == 507 -> "disk_full"
      why is TransferError.Refused && why.status == 401 -> "not_paired"
      cancelled -> "cancelled"
      why != null -> "disconnected"
      else -> "done"
    }
    if (outcome == "done") {
      runCatching {
        val line = connect(5_000)
        line.json("/v1/done", token, JSONObject().put("failed", synchronized(lock) { failed }))
        release(line)
      }
    }
    return figures() + ("outcome" to outcome)
  }

  private val stopped: Boolean get() = cancelled || synchronized(lock) { stop != null }

  /** A thread's own connection, opened again after it broke. */
  private inner class Line {
    private var open: ComputerLine? = null
    fun get(): ComputerLine = open ?: connect(15_000).also {
      open = it
      synchronized(lock) { lines.add(it) }
      if (cancelled) it.close()
    }
    fun drop() = end { it.close() }
    /** After the last use, with nothing half said on it. */
    fun done() = end(release)
    private fun end(how: (ComputerLine) -> Unit) {
      open?.let { line -> synchronized(lock) { lines.remove(line) }; how(line) }
      open = null
    }
  }

  // What to send

  private fun plan() {
    val line = Line()
    try {
      val all = photos.all()
      var index = 0
      while (index < all.size && !stopped) {
        val page = all.subList(index, minOf(index + PAGE, all.size))
        index += page.size
        var attempt = 1
        while (!stopped) {
          try {
            val asked = JSONObject().put("items", JSONArray(page.map { it.key }))
            val have = line.get().json("/v1/check", token, asked).optJSONArray("have") ?: JSONArray()
            val new = page.filterIndexed { i, _ -> !have.optBoolean(i, false) }
            val plan = synchronized(lock) {
              waiting.addAll(new)
              files += new.size
              bytes += new.sumOf { it.size }
              already += page.size - new.size
              JSONObject().put("files", files).put("bytes", bytes).put("planning", index < all.size)
            }
            // Asked again after a break here, the page would be counted twice.
            runCatching { line.get().json("/v1/plan", token, plan) }.onFailure { line.drop() }
            break
          } catch (e: Exception) {
            line.drop()
            if (!retry(e, attempt++)) return
          }
        }
        tell()
      }
    } catch (_: Exception) {
      // The library itself could not be read.
      synchronized(lock) { if (stop == null) stop = TransferError.Unreadable() }
    } finally {
      line.done()
      synchronized(lock) { planned = true }
    }
  }

  // Sending

  private fun sendLoop(pool: ExecutorService) {
    val line = Line()
    try {
      while (!stopped) {
        // From the front: newest first. `planned` is read with it, or the last page could be missed.
        val (item, finished) = synchronized(lock) { waiting.pollFirst() to planned }
        if (item == null) {
          if (finished) return
          Thread.sleep(50)
          continue
        }
        var attempt = 1
        while (!stopped) {
          var sent = 0L
          try {
            if (!send(item, line.get(), pool) { sent += it }) line.drop()
            synchronized(lock) {
              filesDone++
              takenAt = item.takenAt ?: takenAt
            }
            break
          } catch (e: Exception) {
            // A connection with half a file on it cannot carry another.
            line.drop()
            synchronized(lock) { bytesDone -= sent }
            if (cancelled) return
            // The computer has not noticed yet that the last try broke off.
            if (e is TransferError.Refused && e.status == 409) Thread.sleep(1_000)
            if (isAboutTheFile(e, lastTry = attempt >= ATTEMPTS)) {
              synchronized(lock) { failed++ }
              break
            }
            if (!retry(e, attempt++)) break
          }
        }
        tell()
      }
    } catch (_: InterruptedException) {
      // The run is over.
    } finally {
      line.done()
    }
  }

  /** False when this connection is not to be used again. */
  private fun send(item: PhotoItem, line: ComputerLine, pool: ExecutorService, count: (Long) -> Unit): Boolean {
    val input = try { photos.open(item) } catch (_: Exception) { throw TransferError.Unreadable() }
    var total = 0L
    val answering = FutureTask { line.readAnswer() }
    input.use {
      line.beginFile(token, item.meta)
      // Listening while sending: "disk full" comes in the middle of a video.
      pool.execute(answering)
      try {
        while (!answering.isDone) {
          val n = try {
            it.read(line.chunk, ComputerConnection.FRAME_HEAD, ComputerConnection.CHUNK_BYTES)
          } catch (_: Exception) {
            throw TransferError.Unreadable()
          }
          if (n < 0) { line.endFile(); break }
          if (n == 0) continue
          line.sendChunk(n)
          total += n
          count(n.toLong())
          synchronized(lock) { bytesDone += n }
          tell()
        }
      } catch (e: TransferError.Disconnected) {
        // The computer hangs up soon after a "no": that, not the break, is the reason.
        val early = runCatching { answering.get(1, TimeUnit.SECONDS) }.getOrNull()
        if (early == null || early.status == 200) throw e
      }
    }
    val answer = try { answering.get() } catch (e: ExecutionException) { throw e.cause ?: e }
    if (answer.status != 200) throw TransferError.Refused(answer.status, answer.body.optString("error", "failed"))
    // The computer says how much it wrote. Anything else than all of it is a failure.
    if (answer.body.optLong("bytes", -1) != total) throw TransferError.Disconnected()
    if (!answer.keepOpen || !answer.body.has("preview")) return answer.keepOpen
    // The file is there. A picture that does not make it costs a grey square
    // on the computer's screen and at most this connection.
    val image = runCatching { photos.preview(item) }.getOrNull() ?: return true
    val body = JSONObject().put("slot", answer.body.getInt("preview")).put("image", image)
    return runCatching { line.json("/v1/preview", token, body) }.isSuccess
  }

  /** One unreadable photo must not stop the thousands behind it. */
  private fun isAboutTheFile(error: Exception, lastTry: Boolean): Boolean = when (error) {
    is TransferError.Unreadable -> true
    is TransferError.Refused -> when (error.status) {
      401, 507 -> false
      400, 413, 415 -> true
      else -> lastTry
    }
    else -> false
  }

  private fun retry(error: Exception, attempt: Int): Boolean {
    if (cancelled) return false
    val known = error as? TransferError ?: TransferError.Disconnected()
    val final = attempt >= ATTEMPTS || (known is TransferError.Refused && (known.status == 401 || known.status == 507))
    if (final) synchronized(lock) { if (stop == null) stop = known }
    return !final
  }

  // Figures

  private fun figures(): Map<String, Any?> = synchronized(lock) {
    mapOf(
      "planning" to !planned, "files" to files, "bytes" to bytes.toDouble(), "filesDone" to filesDone,
      "bytesDone" to bytesDone.toDouble(), "already" to already, "failed" to failed,
      "seconds" to (System.nanoTime() - started) / 1e9, "takenAt" to takenAt?.toDouble(),
    )
  }

  private fun tell() {
    synchronized(lock) {
      val now = System.nanoTime()
      if (lastReport != 0L && now - lastReport < 250_000_000L) return
      lastReport = now
    }
    report(figures())
  }

  private companion object {
    const val PAGE = 200
    const val ATTEMPTS = 3
    /** The computer may take a while to put a big file on a slow disk. */
    const val SILENCE_NS = 60_000_000_000L
  }
}
