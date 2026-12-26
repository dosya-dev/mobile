package dev.dosya.computertransfer

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlin.concurrent.thread
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** The computer as the QR code described it. */
class ComputerTarget(
  val hosts: List<String>,
  val port: Int,
  /** SHA-256 of the one certificate this computer has. */
  val fingerprint: ByteArray,
  val token: String,
)

sealed class TransferError(message: String) : Exception(message) {
  /** No answer at any address: another network, asleep, or the screen is closed. */
  class Unreachable : TransferError("unreachable")
  /** The connection was there and broke. */
  class Disconnected : TransferError("disconnected")
  /** The computer answered no. */
  class Refused(val status: Int, val code: String) : TransferError(code)
  /** The photo could not be read from the phone. */
  class Unreadable : TransferError("unreadable")
}

class Answer(val status: Int, val body: JSONObject, val keepOpen: Boolean)

/**
 * What a TransferRun needs of the way to the computer: the desktop app's
 * (ComputerConnection) or that of a page in its browser (PageLine).
 */
interface ComputerLine : Closeable {
  /** When something last went in or out, for whoever watches for a dead line. */
  val lastMoved: Long
  /** Where the next chunk's bytes are to be put: up to CHUNK_BYTES, from FRAME_HEAD on. */
  val chunk: ByteArray
  fun json(path: String, token: String, body: JSONObject): JSONObject
  fun beginFile(token: String, meta: JSONObject)
  fun sendChunk(count: Int)
  fun endFile()
  fun readAnswer(): Answer
}

/**
 * One HTTPS connection to the computer. The HTTP is the small part our own
 * receiver speaks: chunked bodies out, Content-Length answers in. Written by
 * hand because the answer has to be heard while the file is still going out
 * ("disk full" comes in the middle of a video), which OkHttp does not do.
 *
 * Same protocol as ios/ComputerConnection.swift.
 */
class ComputerConnection private constructor(private val raw: Socket, private val socket: SSLSocket) : ComputerLine {
  private val input = socket.inputStream
  private val output = socket.outputStream
  private var buffer = ByteArray(0)
  /** A chunk with its frame around it, so that it leaves in one write. */
  private val frame = ByteArray(FRAME_HEAD + CHUNK_BYTES + 2)

  @Volatile override var lastMoved = System.nanoTime()
    private set

  /** The socket underneath: closing the TLS one waits for a write that is stuck. */
  override fun close() {
    try { raw.close() } catch (_: IOException) { }
  }

  // Requests

  override fun json(path: String, token: String, body: JSONObject): JSONObject {
    val payload = body.toString().toByteArray()
    val head = "POST $path HTTP/1.1\r\nhost: computer\r\nauthorization: Bearer $token\r\n" +
      "content-type: application/json\r\ncontent-length: ${payload.size}\r\n\r\n"
    write(head.toByteArray() + payload)
    val answer = readAnswer()
    if (answer.status != 200) throw TransferError.Refused(answer.status, answer.body.optString("error", "failed"))
    return answer.body
  }

  @OptIn(ExperimentalEncodingApi::class)
  override fun beginFile(token: String, meta: JSONObject) = write(
    ("PUT /v1/file HTTP/1.1\r\nhost: computer\r\nauthorization: Bearer $token\r\n" +
      "x-dosya-file: ${Base64.encode(meta.toString().toByteArray())}\r\ntransfer-encoding: chunked\r\n\r\n").toByteArray(),
  )

  override val chunk: ByteArray get() = frame

  override fun sendChunk(count: Int) {
    val size = count.toString(16).padStart(FRAME_HEAD - 2, '0')
    for (i in size.indices) frame[i] = size[i].code.toByte()
    frame[FRAME_HEAD - 2] = CR
    frame[FRAME_HEAD - 1] = LF
    frame[FRAME_HEAD + count] = CR
    frame[FRAME_HEAD + count + 1] = LF
    write(frame, FRAME_HEAD + count + 2)
  }

  override fun endFile() = write("0\r\n\r\n".toByteArray())

  private fun write(data: ByteArray, count: Int = data.size) {
    try {
      output.write(data, 0, count)
      output.flush()
    } catch (_: IOException) {
      throw TransferError.Disconnected()
    }
    lastMoved = System.nanoTime()
  }

  // Answers

  override fun readAnswer(): Answer {
    while (true) {
      val split = endOfHead()
      if (split < 0) {
        if (buffer.size > 64 * 1024) throw TransferError.Disconnected()
        receive()
        continue
      }
      val lines = String(buffer, 0, split, Charsets.ISO_8859_1).split("\r\n")
      val status = lines[0].split(" ").getOrNull(1)?.toIntOrNull() ?: 0
      var length = 0
      var keepOpen = true
      for (line in lines.drop(1)) {
        val name = line.substringBefore(':').trim().lowercase()
        val value = line.substringAfter(':', "").trim()
        if (name == "content-length") length = value.toIntOrNull() ?: -1
        if (name == "connection" && value.equals("close", ignoreCase = true)) keepOpen = false
      }
      if (status == 0 || length !in 0..MAX_ANSWER_BYTES) throw TransferError.Disconnected()
      val from = split + 4
      while (buffer.size < from + length) receive()
      val body = String(buffer, from, length, Charsets.UTF_8)
      buffer = buffer.copyOfRange(from + length, buffer.size)
      return Answer(status, runCatching { JSONObject(body) }.getOrElse { JSONObject() }, keepOpen)
    }
  }

  private fun endOfHead(): Int {
    for (i in 0..buffer.size - 4) {
      if (buffer[i] == CR && buffer[i + 1] == LF && buffer[i + 2] == CR && buffer[i + 3] == LF) return i
    }
    return -1
  }

  private fun receive() {
    val piece = ByteArray(16 * 1024)
    val n = try { input.read(piece) } catch (_: IOException) { -1 }
    if (n <= 0) throw TransferError.Disconnected()
    lastMoved = System.nanoTime()
    buffer = ByteArrayOutputStream(buffer.size + n).apply { write(buffer); write(piece, 0, n) }.toByteArray()
  }

  companion object {
    const val CHUNK_BYTES = 256 * 1024
    /** Eight hex digits (leading zeros are allowed) and a line end. */
    const val FRAME_HEAD = 10
    private const val MAX_ANSWER_BYTES = 4 * 1024 * 1024
    private const val CR: Byte = 13
    private const val LF: Byte = 10

    /**
     * Tries every address the computer offered at once, over every way out
     * the phone has, and keeps the first that answers with the right
     * certificate.
     */
    fun open(target: ComputerTarget, ways: List<SocketFactory>, timeoutMs: Int): ComputerConnection {
      val tls = pinned(target.fingerprint)
      val tries = target.hosts.flatMap { host -> ways.map { way -> host to way } }
      val raws = tries.map { (_, way) -> runCatching { way.createSocket() }.getOrNull() }
      val results = LinkedBlockingQueue<Result<ComputerConnection>>()
      val lock = Any()
      var settled = false
      tries.forEachIndexed { i, (host, _) ->
        thread(name = "dosya-computer-connect", isDaemon = true) {
          val result = runCatching { connect(raws[i] ?: throw IOException("no socket"), host, target.port, tls, timeoutMs) }
          synchronized(lock) { if (settled) result.getOrNull()?.close() else results.put(result) }
        }
      }
      var winner: ComputerConnection? = null
      val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
      try {
        for (i in tries.indices) {
          val result = results.poll(deadline - System.nanoTime(), TimeUnit.NANOSECONDS) ?: break
          winner = result.getOrNull() ?: continue
          break
        }
      } finally {
        synchronized(lock) {
          settled = true
          results.forEach { it.getOrNull()?.close() }
        }
        raws.forEach { if (it != null && it !== winner?.raw) runCatching { it.close() } }
      }
      return winner ?: throw TransferError.Unreachable()
    }

    private fun connect(raw: Socket, host: String, port: Int, tls: SSLSocketFactory, timeoutMs: Int): ComputerConnection {
      try {
        raw.tcpNoDelay = true
        raw.keepAlive = true
        raw.connect(InetSocketAddress(host, port), timeoutMs)
        raw.soTimeout = timeoutMs
        val socket = tls.createSocket(raw, host, port, true) as SSLSocket
        socket.enabledProtocols = socket.supportedProtocols.filter { it == "TLSv1.2" || it == "TLSv1.3" }.toTypedArray()
        socket.startHandshake()
        socket.soTimeout = 0
        return ComputerConnection(raw, socket)
      } catch (e: Exception) {
        runCatching { raw.close() }
        throw e
      }
    }

    /**
     * The only check there is, and the only one that is needed: this is the
     * certificate from the QR code, byte for byte. No authority can vouch for
     * a laptop at 192.168.1.7, so its name and issuer say nothing.
     */
    private fun pinned(fingerprint: ByteArray): SSLSocketFactory {
      val trust = object : X509TrustManager {
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
          val leaf = chain?.firstOrNull() ?: throw CertificateException("no certificate")
          val seen = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
          if (!MessageDigest.isEqual(seen, fingerprint)) throw CertificateException("another computer")
        }
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = throw CertificateException("not a server")
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
      }
      return SSLContext.getInstance("TLS").apply { init(null, arrayOf<TrustManager>(trust), SecureRandom()) }.socketFactory
    }
  }
}
