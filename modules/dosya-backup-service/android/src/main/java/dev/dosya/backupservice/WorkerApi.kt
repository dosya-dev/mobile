package dev.dosya.backupservice

import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** The server said no, or that it cannot right now. */
internal class ApiException(val status: Int, val code: String?, message: String, val retryAfterS: Double?) : IOException(message) {
  /** isWritesPaused in directApi.ts: a 503 that says when to come back is a pause, not an outage. */
  val writesPaused: Boolean
    get() = status == 503 && code != WorkerApi.SURFACE_DISABLED && (
      code == Outcomes.WRITES_PAUSED_CODE ||
        (message ?: "").contains(Outcomes.WRITES_PAUSED_MARKER) ||
        (retryAfterS ?: 0.0) > 0
      )
}

/** Nothing came back. */
internal class NoAnswerException(cause: Throwable? = null) : IOException("no answer", cause)

/** The session is over, or the config was taken away: nothing more can be asked. */
internal class SessionOverException : IOException("no session")

/** How sending the bytes of a file ended. */
internal sealed class PutResult {
  data class Answered(val status: Int) : PutResult()
  object NoAnswer : PutResult()
  /** The phone could not read the file, or it is not the size it was. */
  object Unreadable : PutResult()
}

/**
 * dosya's API with the worker's own session, and the uploads to the links it
 * gives out. A call ends at once when the coroutine is cancelled.
 */
internal class WorkerApi(
  private val vault: ConfigVault,
  config: WorkerConfig,
  http: OkHttpClient = OkHttpClient(),
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val base = config.apiBaseUrl
  private val userId = config.userId
  private val deviceId = config.deviceId

  // No redirects: the session goes to our host and a file to the link it was
  // signed for.
  private val api: OkHttpClient = http.newBuilder()
    .followRedirects(false)
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .build()

  /** Storage answers only once it has all of the file. */
  private val storage: OkHttpClient = api.newBuilder().readTimeout(2, TimeUnit.MINUTES).build()

  private val refreshing = Mutex()

  /** Makes a read see what an earlier call wrote (contextHeaders in src/api/client.ts). */
  @Volatile private var bookmark: String? = null

  private class Answer(val status: Int, val text: String, val retryAfter: String?, val challenged: Boolean)

  suspend fun post(path: String, body: JSONObject): JSONObject {
    var session = current()
    var answer = send(path, body, session.access)
    if (answer.status == 401) {
      session = refresh(session)
      answer = send(path, body, session.access)
      // Refused right after it was renewed: there is no session behind it.
      if (answer.status == 401) sessionOver(session)
    }
    return read(answer)
  }

  /** The file, streamed, to a link that carries its own authorization. */
  suspend fun put(url: String, headers: Map<String, String>, size: Long, open: () -> InputStream): PutResult {
    val body = FileBody(headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value, size, open)
    val request = try {
      Request.Builder().url(url).put(body).apply { headers.forEach { (name, value) -> header(name, value) } }.build()
    } catch (_: IllegalArgumentException) {
      return PutResult.NoAnswer
    }
    return try {
      PutResult.Answered(await(storage.newCall(request)) { it.code })
    } catch (_: IOException) {
      if (body.unreadable) PutResult.Unreadable else PutResult.NoAnswer
    }
  }

  private fun current(): WorkerSession {
    val config = vault.read()
    if (config == null || config.userId != userId) throw SessionOverException()
    return config.session ?: throw SessionOverException()
  }

  private suspend fun send(path: String, body: JSONObject, access: String?): Answer {
    val request = Request.Builder().url(base + path).post(body.toString().toRequestBody(JSON)).apply {
      if (access != null) header("Authorization", "Bearer $access")
      if (deviceId.isNotEmpty()) header("X-Dosya-Device", deviceId)
      bookmark?.let { header("X-D1-Bookmark", it) }
    }.build()
    return try {
      await(api.newCall(request)) { r ->
        r.header("x-d1-bookmark")?.let { bookmark = it }
        Answer(
          status = r.code,
          text = r.body?.string() ?: "",
          retryAfter = r.header("Retry-After"),
          challenged = r.header("cf-mitigated").equals("challenge", ignoreCase = true),
        )
      }
    } catch (e: IOException) {
      throw NoAnswerException(e)
    }
  }

  private fun read(answer: Answer): JSONObject {
    val json = try {
      JSONObject(answer.text)
    } catch (_: Exception) {
      null
    }
    if (answer.challenged) throw ApiException(answer.status, EDGE_CHALLENGE, "The request was refused", null)
    if (answer.status in 200..299) return json ?: throw NoAnswerException()
    val retryAfter = if (answer.status == 429 || answer.status == 503) {
      answer.retryAfter?.toDoubleOrNull() ?: json?.numberOrNull("retry_after_s")
    } else {
      null
    }
    throw ApiException(
      answer.status,
      json?.textOrNull("code"),
      json?.textOrNull("error") ?: json?.textOrNull("message") ?: "Request failed (${answer.status})",
      retryAfter,
    )
  }

  /**
   * One at a time: the server keeps only the last token it replaced, so two
   * renewals from the same one could leave us with a dead pair. The new pair
   * is on disk before it is used. Only a 401 ends the session.
   */
  private suspend fun refresh(refused: WorkerSession): WorkerSession = refreshing.withLock {
    val held = current()
    if (held.access != refused.access) return@withLock held
    var tries = 0
    while (true) {
      // No Authorization: the token it would carry is the one that ran out.
      val answer = send("/api/auth/mobile/refresh", JSONObject().put("refresh_token", held.refresh), null)
      if (answer.status == 401 && !answer.challenged) sessionOver(held)
      // The server is in the middle of renewing this very token.
      if (answer.status == 503 && tries++ == 0) {
        delay(REFRESH_AGAIN_MS)
        continue
      }
      val json = read(answer)
      val access = json.textOrNull("access_token")
      val refresh = json.textOrNull("refresh_token")
      if (access == null || refresh == null) throw NoAnswerException()
      val next = WorkerSession(access, refresh)
      // Signed out or replaced meanwhile: this pair belongs to nobody now.
      if (!vault.renew(held.refresh, next)) throw SessionOverException()
      return@withLock next
    }
    @Suppress("UNREACHABLE_CODE")
    held
  }

  private fun sessionOver(session: WorkerSession): Nothing {
    vault.end(session.refresh, now())
    throw SessionOverException()
  }

  /** The answer is read before the call counts as over, so a cancel ends that too. */
  private suspend fun <T> await(call: Call, read: (Response) -> T): T = suspendCancellableCoroutine { waiting ->
    waiting.invokeOnCancellation { call.cancel() }
    call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        waiting.resumeWithException(e)
      }

      override fun onResponse(call: Call, response: Response) {
        val value = try {
          response.use(read)
        } catch (e: IOException) {
          waiting.resumeWithException(e)
          return
        }
        waiting.resume(value)
      }
    })
  }

  private class FileBody(private val type: String?, private val size: Long, private val open: () -> InputStream) : RequestBody() {
    @Volatile var unreadable = false

    override fun contentType() = type?.toMediaTypeOrNull()

    /** Part of what the link was signed for, so never chunked. */
    override fun contentLength() = size

    override fun writeTo(sink: BufferedSink) {
      local(open).use { stream ->
        val buffer = ByteArray(CHUNK)
        var left = size
        while (left > 0) {
          val n = local { stream.read(buffer, 0, minOf(left, CHUNK.toLong()).toInt()) }
          if (n < 0) local { throw IOException("The file is shorter than it was") }
          sink.write(buffer, 0, n)
          left -= n
        }
        if (local { stream.read() } != -1) local { throw IOException("The file is longer than it was") }
      }
    }

    /** Told apart from the connection failing, which throws the same thing. */
    private inline fun <T> local(read: () -> T): T = try {
      read()
    } catch (e: Exception) {
      unreadable = true
      throw e as? IOException ?: IOException(e)
    }
  }

  companion object {
    const val SURFACE_DISABLED = "surface_disabled"
    const val EDGE_CHALLENGE = "edge_challenge"
    private const val REFRESH_AGAIN_MS = 2_000L
    private const val CHUNK = 64 * 1024
    private val JSON = "application/json".toMediaType()
  }
}

internal fun JSONObject.textOrNull(key: String): String? = if (isNull(key)) null else optString(key).ifEmpty { null }

internal fun JSONObject.numberOrNull(key: String): Double? = optDouble(key).takeIf { it.isFinite() }
