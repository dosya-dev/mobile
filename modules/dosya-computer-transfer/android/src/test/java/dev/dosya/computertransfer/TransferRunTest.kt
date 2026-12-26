package dev.dosya.computertransfer

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.atomic.AtomicInteger
import javax.net.SocketFactory
import kotlin.concurrent.thread

class TransferRunTest {
  private val computer = FakeComputer()
  @After fun close() = computer.close()

  private fun connect(target: ComputerTarget = computer.target, timeoutMs: Int = 5_000) =
    ComputerConnection.open(target, listOf(SocketFactory.getDefault()), timeoutMs)

  private open class Photos(val count: Int, val size: Int = 1000) : PhotoSource {
    override fun all() = List(count) { PhotoItem(it.toLong(), "IMG_$it.jpg", size.toLong(), 1_700_000_000_000 - it) }
    override fun open(item: PhotoItem): InputStream = content(item).inputStream()
    override fun preview(item: PhotoItem): String? = "/9j/AAAA"
    fun content(item: PhotoItem) = ByteArray(size) { (it * 31 + item.id).toByte() }
  }

  private fun run(photos: PhotoSource) = TransferRun(FakeComputer.TOKEN, photos, { connect() }) { }

  @Test fun `talks to the computer of the code`() {
    val answer = connect().use { it.json("/v1/hello", FakeComputer.TOKEN, JSONObject()) }
    assertEquals("Mac", answer.getString("computerName"))
  }

  @Test fun `refuses a computer with another certificate`() {
    val other = ComputerTarget(computer.target.hosts, computer.target.port, ByteArray(32), FakeComputer.TOKEN)
    assertThrows(TransferError.Unreachable::class.java) { connect(other) }
  }

  @Test fun `finds the address that answers among those that do not`() {
    // 192.0.2.0 is reserved for documentation: nobody is there.
    val many = ComputerTarget(listOf("192.0.2.1", "127.0.0.1"), computer.target.port, FakeComputer.pin, FakeComputer.TOKEN)
    val started = System.nanoTime()
    connect(many).close()
    assertTrue((System.nanoTime() - started) / 1e9 < 4)
  }

  @Test fun `sends every file whole, with its picture`() {
    val photos = Photos(450, size = 300_000)
    val end = run(photos).run()
    assertEquals("done", end["outcome"])
    assertEquals(450, end["filesDone"])
    assertEquals(450 * 300_000.0, end["bytesDone"])
    for (item in photos.all()) assertArrayEquals(photos.content(item), computer.files[item.fileName])
    assertEquals(450, computer.previews.size)
    assertEquals(false, computer.plans.last().getBoolean("planning"))
    assertEquals(450, computer.plans.last().getInt("files"))
    assertEquals(0, computer.done!!.getInt("failed"))
    assertTrue("newest first", computer.order.indexOf("IMG_0.jpg") < 10)
  }

  @Test fun `sends only what the computer does not have`() {
    repeat(8) { computer.have.add("media:$it") }
    val end = run(Photos(10)).run()
    assertEquals(setOf("IMG_8.jpg", "IMG_9.jpg"), computer.files.keys)
    assertEquals(8, end["already"])
  }

  @Test fun `ends well with nothing to send`() {
    assertEquals("done", run(Photos(0)).run()["outcome"])
  }

  @Test fun `one photo that cannot be read costs only itself`() {
    val end = run(object : Photos(20) {
      override fun open(item: PhotoItem) = when (item.id) {
        3L -> throw IOException("gone")
        4L -> object : InputStream() {
          var n = 0
          override fun read(): Int = if (n++ < 500) 1 else throw IOException("broke off")
        }
        else -> super.open(item)
      }
    }).run()
    assertEquals("done", end["outcome"])
    assertEquals(18, end["filesDone"])
    assertEquals(2, end["failed"])
    assertEquals(18_000.0, end["bytesDone"])
  }

  @Test fun `a file the computer does not take is counted, and the rest go`() {
    computer.refuse = { if (it == "IMG_2.jpg") 415 to "not_media" else null }
    val end = run(Photos(10)).run()
    assertEquals(listOf<Any?>("done", 9, 1), listOf(end["outcome"], end["filesDone"], end["failed"]))
  }

  @Test fun `hears that the disk is full in the middle of a big file`() {
    computer.refuse = { 507 to "disk_full" }
    assertEquals("disk_full", run(Photos(3, size = 30_000_000)).run()["outcome"])
    assertNull(computer.done)
  }

  @Test fun `stops when the computer no longer knows the phone`() {
    computer.token = "another"
    assertEquals("not_paired", run(Photos(3)).run()["outcome"])
  }

  @Test fun `tries again after the connection broke, and counts the bytes once`() {
    val breaks = AtomicInteger(1)
    computer.refuse = { if (it == "IMG_1.jpg" && breaks.getAndDecrement() > 0) 0 to "" else null }
    val end = run(Photos(5, size = 2_000_000)).run()
    assertEquals(listOf<Any?>("done", 5, 0, 10_000_000.0), listOf(end["outcome"], end["filesDone"], end["failed"], end["bytesDone"]))
  }

  @Test fun `a computer that went away ends the run`() {
    computer.refuse = { computer.close(); 0 to "" }
    assertEquals("disconnected", run(Photos(5)).run()["outcome"])
  }

  @Test fun `a picture that is refused does not fail its file`() {
    computer.refusePreview = true
    val end = run(Photos(5)).run()
    assertEquals(listOf<Any?>(5, 0), listOf(end["filesDone"], end["failed"]))
  }

  @Test fun `stops at once when asked, also in a stuck read`() {
    val run = run(object : Photos(5) {
      override fun open(item: PhotoItem) = object : InputStream() {
        override fun read(): Int { Thread.sleep(5); return 1 }
        override fun read(b: ByteArray, off: Int, len: Int): Int { Thread.sleep(5); return 1 }
      }
    })
    thread { Thread.sleep(300); run.cancel() }
    val started = System.nanoTime()
    assertEquals("cancelled", run.run()["outcome"])
    assertTrue((System.nanoTime() - started) / 1e9 < 3)
  }
}
