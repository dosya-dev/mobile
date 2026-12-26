package dev.dosya.computertransfer

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** The browser's side: src/lib/phone-receive, as little of it as the tests need. */
private class FakePage(private val port: Int, key: ByteArray, lines: Int = 4) {
  private val key = SecretKeySpec(key, "AES")
  val files = ConcurrentHashMap<String, ByteArray>()
  val have: MutableSet<String> = Collections.synchronizedSet(HashSet())
  val asked: MutableList<String> = Collections.synchronizedList(ArrayList())
  @Volatile var refuse: (String) -> Int? = { null }
  /** Hangs up in the middle of this file, once. */
  @Volatile var hangUpAt: String? = null
  @Volatile var open = true

  init { repeat(lines) { thread(isDaemon = true) { while (open) { runCatching { line() }; Thread.sleep(20) } } } }

  private fun nonce(id: ByteArray, n: Int) = ByteBuffer.allocate(12).put(id).putInt(n).array()

  private fun line() {
    val http = URL("http://127.0.0.1:$port/line").openConnection() as HttpURLConnection
    val input = DataInputStream(http.inputStream.buffered())
    try {
      val id = ByteArray(8).also { input.readFully(it) }
      var received = 0
      var answered = 0
      fun next(): Pair<Int, ByteArray> {
        while (true) {
          val sealed = ByteArray(input.readInt()).also { input.readFully(it) }
          val plain = PageServer.cipher(Cipher.DECRYPT_MODE, key, nonce(id, received++)).doFinal(sealed)
          if (plain[0].toInt() != 0) return plain[0].toInt() to plain.copyOfRange(1, plain.size)
        }
      }
      fun answer(status: Int, body: JSONObject) {
        val sealed = PageServer.cipher(Cipher.ENCRYPT_MODE, key, nonce(id, Int.MIN_VALUE + answered++))
          .doFinal(JSONObject().put("status", status).put("body", body).toString().toByteArray())
        assertEquals(200, post(id.joinToString("") { "%02x".format(it) }, sealed))
      }
      while (open) {
        val (type, body) = next()
        val said = JSONObject(String(body))
        if (type == 1) {
          asked.add(said.getString("path"))
          val items = said.getJSONObject("body").optJSONArray("items")
          answer(200, if (items == null) JSONObject() else JSONObject().put("have", JSONArray(List(items.length()) { items.getJSONObject(it).getString("id") in have })))
          continue
        }
        val name = said.getString("fileName")
        refuse(name)?.let { answer(it, JSONObject().put("error", "no")); return }
        val file = ByteArrayOutputStream()
        while (true) {
          val (kind, data) = next()
          if (kind == 4) break
          file.write(data)
          if (name == hangUpAt) { hangUpAt = null; return }
        }
        files[name] = file.toByteArray()
        answer(200, JSONObject().put("bytes", file.size()).put("preview", 1))
      }
    } finally {
      http.disconnect()
    }
  }

  fun post(line: String, body: ByteArray): Int {
    val http = URL("http://127.0.0.1:$port/answer/$line").openConnection() as HttpURLConnection
    http.requestMethod = "POST"
    http.doOutput = true
    http.outputStream.use { it.write(body) }
    // Read to the end, or the connection is not used again and stays open.
    return http.responseCode.also { (if (it == 200) http.inputStream else http.errorStream)?.use { body -> body.readBytes() } }
  }
}

class PageServerTest {
  private val key = ByteArray(32) { it.toByte() }
  private val server = PageServer(key)
  private val page = FakePage(server.port, key)
  @After fun close() { page.open = false; server.close() }

  private class Photos(val count: Int, val size: Int = 1000) : PhotoSource {
    override fun all() = List(count) { PhotoItem(it.toLong(), "IMG_$it.jpg", size.toLong(), 1_700_000_000_000 - it) }
    override fun open(item: PhotoItem): InputStream = content(item).inputStream()
    override fun preview(item: PhotoItem): String? = "/9j/AAAA"
    fun content(item: PhotoItem) = ByteArray(size) { (it * 31 + item.id).toByte() }
  }
  private fun run(photos: PhotoSource) =
    TransferRun("", photos, { server.line(it) }, senders = 3, release = { server.putBack(it as PageLine) }) { }.run()

  @Test fun `sends every file whole, and again only what is new`() {
    val photos = Photos(300, size = 300_000)
    val end = run(photos)
    assertEquals(listOf<Any?>("done", 300, 0), listOf(end["outcome"], end["filesDone"], end["failed"]))
    for (item in photos.all()) assertArrayEquals(photos.content(item), page.files[item.fileName])
    assertEquals(1, page.asked.count { it == "/v1/done" })
    repeat(300) { page.have.add("media:$it") }
    assertEquals(300, run(photos)["already"])
  }

  @Test fun `goes on over a new line after one broke in the middle of a file`() {
    page.hangUpAt = "IMG_1.jpg"
    val end = run(Photos(5, size = 2_000_000))
    assertEquals(listOf<Any?>("done", 5, 0, 10_000_000.0), listOf(end["outcome"], end["filesDone"], end["failed"], end["bytesDone"]))
  }

  @Test fun `one file that is refused costs only itself, a full disk the run`() {
    page.refuse = { if (it == "IMG_2.jpg") 415 else null }
    val end = run(Photos(10, size = 1_000_000))
    assertEquals(listOf<Any?>("done", 9, 1), listOf(end["outcome"], end["filesDone"], end["failed"]))
    page.refuse = { 507 }
    assertEquals("disk_full", run(Photos(3, size = 20_000_000))["outcome"])
  }

  @Test fun `an answer from somebody without the key changes nothing`() {
    val line = server.line(5_000)
    assertEquals(400, page.post(line.name, ByteArray(64)))
    assertEquals(404, page.post("0000000000000000", ByteArray(64)))
    assertEquals(0, line.json("/v1/hello", "", JSONObject()).length())
    server.putBack(line)
  }

  @Test fun `says it when no page comes`() {
    PageServer(key).use { lonely ->
      val started = System.nanoTime()
      assertThrows(TransferError.Unreachable::class.java) { lonely.line(300) }
      assertTrue((System.nanoTime() - started) / 1e9 < 2)
    }
  }

  @OptIn(ExperimentalEncodingApi::class)
  @Test fun `leaves its address readable only with the key`() {
    val text = server.address(listOf("192.168.1.7"))
    assertFalse(text.contains("192"))
    assertNotEquals(text, server.address(listOf("192.168.1.7")))
    val bytes = Base64.UrlSafe.decode(text.padEnd((text.length + 3) / 4 * 4, '='))
    val plain = PageServer.cipher(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), bytes.copyOf(12)).doFinal(bytes.copyOfRange(12, bytes.size))
    assertEquals(server.port, JSONObject(String(plain)).getInt("port"))
  }
}
