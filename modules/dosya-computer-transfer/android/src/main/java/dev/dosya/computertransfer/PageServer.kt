package dev.dosya.computertransfer

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.ArrayDeque
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * The way to a computer that has only a browser open.
 *
 * A page cannot be called, so here the phone listens and the page opens a few
 * long requests ("lines"). Over a line go the same questions and files as to
 * the desktop app. The network is plain HTTP, because no certificate can be
 * had for a phone in a living room, so every frame is sealed with the key of
 * the QR code. Same as ios/PageServer.swift; the page's side, with the whole
 * format: src/lib/phone-receive/line.ts.
 */
class PageServer(key: ByteArray) : Closeable {
  private val key = SecretKeySpec(key, "AES")
  private val listener = ServerSocket(0, 50)
  private val lock = Object()
  private val sockets = HashSet<Socket>()
  private val lines = HashMap<String, PageLine>()
  private val idle = ArrayDeque<PageLine>()
  private var closed = false
  private val pings = Executors.newSingleThreadScheduledExecutor { Thread(it, "dosya-page-ping").apply { isDaemon = true } }

  val port: Int get() = listener.localPort

  init {
    thread(name = "dosya-page-listen", isDaemon = true) {
      while (true) {
        val socket = try { listener.accept() } catch (_: IOException) { break }
        val welcome = synchronized(lock) { !closed && sockets.size < MAX_SOCKETS && sockets.add(socket) }
        if (welcome) thread(name = "dosya-page-request", isDaemon = true) { serve(socket) } else runCatching { socket.close() }
      }
    }
    pings.scheduleWithFixedDelay({ synchronized(lock) { lines.values.toList() }.forEach { it.ping() } }, PING_S, PING_S, TimeUnit.SECONDS)
  }

  /** Where the page finds this phone, readable only with the key. */
  @OptIn(ExperimentalEncodingApi::class)
  fun address(hosts: List<String> = hosts()): String {
    val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
    val sealed = cipher(Cipher.ENCRYPT_MODE, key, nonce).doFinal(JSONObject().put("hosts", JSONArray(hosts)).put("port", port).toString().toByteArray())
    return Base64.UrlSafe.encode(nonce + sealed).trimEnd('=')
  }

  override fun close() {
    val open = synchronized(lock) {
      closed = true
      lock.notifyAll()
      sockets.toList()
    }
    pings.shutdownNow()
    runCatching { listener.close() }
    open.forEach { runCatching { it.close() } }
  }

  /** A line that nobody uses, or the next one the page opens. */
  fun line(timeoutMs: Int): PageLine {
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
    synchronized(lock) {
      while (!closed) {
        idle.pollFirst()?.let { if (it.alive) return it else null } ?: run {
          val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
          if (left <= 0) throw TransferError.Unreachable()
          if (idle.isEmpty()) lock.wait(left)
        }
      }
    }
    throw TransferError.Unreachable()
  }

  /** A line after its last use. Whole ones are kept for the next. */
  fun putBack(line: PageLine) {
    synchronized(lock) {
      if (!line.alive) return
      idle.addLast(line)
      lock.notifyAll()
    }
  }

  // HTTP, the little of it a browser needs here

  private fun serve(socket: Socket) {
    try {
      socket.tcpNoDelay = true
      socket.keepAlive = true
      val input = BufferedInputStream(socket.getInputStream(), 64 * 1024)
      while (true) {
        val head = readHead(input) ?: return
        val (method, path) = head[0].split(" ").let { (it.getOrNull(0) ?: "") to (it.getOrNull(1) ?: "") }
        var length = 0
        for (line in head.drop(1)) {
          val name = line.substringBefore(':').trim().lowercase()
          if (name == "content-length") length = line.substringAfter(':').trim().toIntOrNull() ?: -1
          if (name == "transfer-encoding") length = -1
        }
        if (length !in 0..MAX_BODY_BYTES) return
        val body = ByteArray(length)
        var at = 0
        while (at < length) {
          val n = input.read(body, at, length - at)
          if (n < 0) return
          at += n
        }
        if (method == "GET" && path == "/line") return hold(socket, input)
        val status = when {
          method == "OPTIONS" || (method == "GET" && path == "/hello") -> "200 OK"
          method == "POST" && path.startsWith("/answer/") -> {
            val line = synchronized(lock) { lines[path.removePrefix("/answer/")] }
            if (line == null) "404 Not Found" else if (line.answered(body)) "200 OK" else "400 Bad Request"
          }
          else -> "404 Not Found"
        }
        socket.getOutputStream().run {
          write("HTTP/1.1 $status\r\n${CORS}content-type: application/json\r\ncontent-length: 2\r\n\r\n{}".toByteArray())
          flush()
        }
      }
    } catch (_: IOException) {
      // The page hung up.
    } finally {
      runCatching { socket.close() }
      synchronized(lock) { sockets.remove(socket) }
    }
  }

  private fun readHead(input: InputStream): List<String>? {
    val head = ByteArrayOutputStream()
    var ends = 0
    while (ends < 4) {
      val b = input.read()
      if (b < 0 || head.size() > 16 * 1024) return null
      head.write(b)
      ends = if (b == (if (ends % 2 == 0) 13 else 10)) ends + 1 else if (b == 13) 1 else 0
    }
    return head.toString("ISO-8859-1").trimEnd().split("\r\n")
  }

  /** Stays for as long as the line does. The page says nothing here: what comes is its hanging up. */
  private fun hold(socket: Socket, input: InputStream) {
    val line = PageLine(socket, key)
    synchronized(lock) { lines[line.name] = line }
    try {
      line.begin("HTTP/1.1 200 OK\r\n${CORS}content-type: application/octet-stream\r\nconnection: close\r\n\r\n")
      putBack(line)
      while (input.read() >= 0) { /* nothing is expected */ }
    } finally {
      line.close()
      synchronized(lock) {
        lines.remove(line.name)
        idle.remove(line)
      }
    }
  }

  companion object {
    private const val MAX_SOCKETS = 24
    private const val MAX_BODY_BYTES = 1024 * 1024
    private const val PING_S = 5L
    private const val CORS = "access-control-allow-origin: *\r\naccess-control-allow-methods: GET, POST\r\naccess-control-allow-headers: *\r\n" +
      "access-control-allow-private-network: true\r\naccess-control-max-age: 600\r\ncache-control: no-store\r\n"

    internal fun cipher(mode: Int, key: SecretKeySpec, nonce: ByteArray): Cipher =
      Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, key, GCMParameterSpec(128, nonce)) }

    /** This phone's addresses in the room: Wi-Fi, a cable, or its own hotspot. Not mobile data, not a VPN. */
    fun hosts(): List<String> = runCatching {
      NetworkInterface.getNetworkInterfaces().toList()
        .filter { it.isUp && !it.isLoopback && Regex("^(wlan|eth|en|ap|swlan|softap|rndis|usb|br).*").matches(it.name) }
        .flatMap { it.inetAddresses.toList() }
        .filterIsInstance<Inet4Address>()
        .filter { it.isSiteLocalAddress || it.isLinkLocalAddress }
        .mapNotNull { it.hostAddress }
        .take(6)
    }.getOrDefault(emptyList())
  }
}

/** One line to the page. Used by one sender at a time, like a ComputerConnection. */
class PageLine internal constructor(private val socket: Socket, private val key: SecretKeySpec) : ComputerLine {
  private val id = ByteArray(8).also { SecureRandom().nextBytes(it) }
  val name = id.joinToString("") { "%02x".format(it) }
  private val output = DataOutputStream(socket.getOutputStream())
  private val answers = LinkedBlockingQueue<Answer>()
  private var sent = 0
  private var heard = 0
  @Volatile var alive = true
    private set
  @Volatile override var lastMoved = System.nanoTime()
    private set

  override val chunk = ByteArray(ComputerConnection.FRAME_HEAD + ComputerConnection.CHUNK_BYTES + 2)

  internal fun begin(head: String) {
    synchronized(output) {
      output.write(head.toByteArray() + id)
      output.flush()
    }
  }

  override fun close() {
    alive = false
    runCatching { socket.close() }
    answers.offer(HUNG_UP)
  }

  private fun nonce(counter: Int): ByteArray = ByteBuffer.allocate(12).put(id).putInt(counter).array()

  private fun write(type: Int, body: ByteArray, from: Int = 0, count: Int = body.size) {
    try {
      // The counter and the write go together: the page opens frames in order.
      synchronized(output) {
        if (!alive || sent < 0) throw TransferError.Disconnected()
        val cipher = PageServer.cipher(Cipher.ENCRYPT_MODE, key, nonce(sent++))
        val sealed = ByteArray(cipher.getOutputSize(1 + count))
        val first = cipher.update(byteArrayOf(type.toByte()), 0, 1, sealed, 0)
        val size = first + cipher.doFinal(body, from, count, sealed, first)
        output.writeInt(size)
        output.write(sealed, 0, size)
        output.flush()
      }
    } catch (_: IOException) {
      close()
      throw TransferError.Disconnected()
    }
    if (type != PING) lastMoved = System.nanoTime()
  }

  internal fun ping() {
    // A sender that is in the middle of a write says enough.
    if (alive && System.nanoTime() - lastMoved > 1_000_000_000L) thread(name = "dosya-page-ping", isDaemon = true) { runCatching { write(PING, ByteArray(0)) } }
  }

  override fun json(path: String, token: String, body: JSONObject): JSONObject {
    write(ASK, JSONObject().put("path", path).put("body", body).toString().toByteArray())
    val answer = readAnswer()
    if (answer.status != 200) throw TransferError.Refused(answer.status, answer.body.optString("error", "failed"))
    return answer.body
  }

  override fun beginFile(token: String, meta: JSONObject) = write(FILE, meta.toString().toByteArray())
  override fun sendChunk(count: Int) = write(DATA, chunk, ComputerConnection.FRAME_HEAD, count)
  override fun endFile() = write(END, ByteArray(0))

  /** False when it does not open: not from our page, or not in its turn. */
  internal fun answered(sealed: ByteArray): Boolean = synchronized(answers) {
    val value = runCatching {
      JSONObject(String(PageServer.cipher(Cipher.DECRYPT_MODE, key, nonce(Int.MIN_VALUE + heard)).doFinal(sealed), Charsets.UTF_8))
    }.getOrNull() ?: return false
    heard++
    lastMoved = System.nanoTime()
    answers.offer(Answer(value.optInt("status"), value.optJSONObject("body") ?: JSONObject(), true))
  }

  override fun readAnswer(): Answer {
    val answer = answers.take()
    if (answer === HUNG_UP) {
      answers.offer(HUNG_UP)
      throw TransferError.Disconnected()
    }
    return answer
  }

  private companion object {
    const val PING = 0
    const val ASK = 1
    const val FILE = 2
    const val DATA = 3
    const val END = 4
    val HUNG_UP = Answer(0, JSONObject(), false)
  }
}
