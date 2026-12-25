package dev.dosya.computertransfer

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.File
import java.net.Socket
import java.nio.file.Files
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlin.concurrent.thread
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** A computer on localhost that speaks as much of the protocol as the tests need. */
@OptIn(ExperimentalEncodingApi::class)
class FakeComputer : AutoCloseable {
  val files = ConcurrentHashMap<String, ByteArray>()
  val order = CopyOnWriteArrayList<String>()
  val plans = CopyOnWriteArrayList<JSONObject>()
  val previews = CopyOnWriteArrayList<Int>()
  val have = HashSet<String>()
  @Volatile var done: JSONObject? = null
  /** The answer to a file, before its body is read. Null takes it. A status of 0 hangs up. */
  @Volatile var refuse: (name: String) -> Pair<Int, String>? = { null }
  @Volatile var refusePreview = false
  @Volatile var token = TOKEN

  private val server = context.serverSocketFactory.createServerSocket(0) as SSLServerSocket
  private val open = CopyOnWriteArrayList<Socket>()
  val target = ComputerTarget(listOf("127.0.0.1"), server.localPort, pin, TOKEN)

  init {
    thread(isDaemon = true) {
      while (true) {
        val socket = try { server.accept() } catch (_: Exception) { return@thread }
        open.add(socket)
        thread(isDaemon = true) { try { serve(socket) } catch (_: Exception) { } finally { runCatching { socket.close() } } }
      }
    }
  }

  private fun serve(socket: Socket) {
    val input = DataInputStream(socket.inputStream.buffered())
    fun line(): String {
      val out = StringBuilder()
      while (true) { val c = input.readByte().toInt(); if (c == 10) return out.toString().trimEnd('\r'); out.append(c.toChar()) }
    }
    fun answer(status: Int, body: JSONObject) {
      val bytes = body.toString().toByteArray()
      socket.outputStream.write("HTTP/1.1 $status X\r\nContent-Length: ${bytes.size}\r\n\r\n".toByteArray() + bytes)
      socket.outputStream.flush()
    }
    while (true) {
      val path = line().split(" ")[1]
      val headers = generateSequence { line().takeIf { it.isNotEmpty() } }.associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
      if (headers["authorization"] != "Bearer $token") { answer(401, JSONObject().put("error", "not_paired")); return }
      if (path == "/v1/file") {
        val meta = JSONObject(String(Base64.decode(headers.getValue("x-dosya-file"))))
        val name = meta.getString("name")
        refuse(name)?.let { (status, code) ->
          if (status != 0) answer(status, JSONObject().put("error", code))
          Thread.sleep(50)
          return
        }
        val body = ByteArrayOutputStream()
        while (true) {
          val piece = ByteArray(line().toInt(16))
          input.readFully(piece)
          line()
          if (piece.isEmpty()) break
          body.write(piece)
        }
        files[name] = body.toByteArray()
        order.add(name)
        answer(200, JSONObject().put("bytes", body.size()).put("preview", order.size - 1))
        continue
      }
      val body = JSONObject(String(ByteArray(headers.getValue("content-length").toInt()).also { input.readFully(it) }))
      when (path) {
        "/v1/check" -> {
          val items = body.getJSONArray("items")
          answer(200, JSONObject().put("have", JSONArray(List(items.length()) { items.getJSONObject(it).getString("id") in have })))
        }
        "/v1/plan" -> { plans.add(body); answer(200, JSONObject()) }
        "/v1/preview" -> if (refusePreview) answer(400, JSONObject().put("error", "bad_request")) else { previews.add(body.getInt("slot")); answer(200, JSONObject()) }
        "/v1/done" -> { done = body; answer(200, JSONObject()) }
        else -> answer(200, JSONObject().put("computerName", "Mac"))
      }
    }
  }

  override fun close() { server.close(); open.forEach { runCatching { it.close() } } }

  companion object {
    const val TOKEN = "tok_en-tok_en-tok_en"

    /** Made for the run: a key in the repository would be one more secret to explain. */
    private val keys: KeyStore by lazy {
      val dir = Files.createTempDirectory("fake-computer").toFile()
      val file = File(dir, "k.p12")
      val made = ProcessBuilder(
        "${System.getProperty("java.home")}/bin/keytool", "-genkeypair", "-alias", "k", "-keyalg", "EC", "-dname", "CN=Mac",
        "-validity", "2", "-storetype", "PKCS12", "-keystore", file.path, "-storepass", "changeit",
      ).redirectErrorStream(true).start().apply { inputStream.readBytes() }.waitFor()
      check(made == 0) { "keytool failed" }
      KeyStore.getInstance("PKCS12").apply { file.inputStream().use { load(it, "changeit".toCharArray()) } }.also { dir.deleteRecursively() }
    }
    private val context: SSLContext by lazy {
      val managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(keys, "changeit".toCharArray()) }
      SSLContext.getInstance("TLS").apply { init(managers.keyManagers, null, null) }
    }
    val pin: ByteArray by lazy { MessageDigest.getInstance("SHA-256").digest(keys.getCertificate("k").encoded) }
  }
}
