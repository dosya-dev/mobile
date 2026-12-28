package dev.dosya.backupservice

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

class WorkerApiTest {
  private val server = MockWebServer()
  private val blobs = MemoryBlobs()
  private val vault = ConfigVault(blobs)
  private lateinit var api: WorkerApi

  @Before fun start() {
    server.start()
    vault.set(configJson(base = server.url("/").toString()).toString())
    api = WorkerApi(vault, vault.read()!!, now = { 77 })
  }

  @After fun stop() = server.shutdown()

  private fun answer(status: Int, body: String = "{}", vararg headers: Pair<String, String>) {
    server.enqueue(MockResponse().setResponseCode(status).setBody(body).apply { headers.forEach { setHeader(it.first, it.second) } })
  }

  private fun taken(): RecordedRequest = server.takeRequest(2, TimeUnit.SECONDS)!!
  private suspend fun ask() = api.post("/api/x", JSONObject().put("q", 1))

  private inline fun <reified T : Throwable> failsWith(body: () -> Unit): T {
    try {
      body()
    } catch (e: Throwable) {
      if (e is T) return e
      throw e
    }
    fail("nothing thrown")
    throw AssertionError()
  }

  @Test fun `an expired token is renewed once, stored, and then used`() = runBlocking {
    answer(401)
    answer(200, """{"ok":true,"access_token":"a1","refresh_token":"r1"}""")
    answer(200, """{"v":2}""", "x-d1-bookmark" to "b1")
    answer(200, """{"v":3}""")
    assertEquals(2, ask().getInt("v"))
    ask()
    val first = taken()
    assertEquals("Bearer a0", first.getHeader("Authorization"))
    assertEquals("d1", first.getHeader("X-Dosya-Device"))
    val refresh = taken()
    assertEquals("/api/auth/mobile/refresh", refresh.path)
    assertNull(refresh.getHeader("Authorization"))
    assertEquals("r0", JSONObject(refresh.body.readUtf8()).getString("refresh_token"))
    assertEquals("Bearer a1", taken().getHeader("Authorization"))
    assertEquals("b1", taken().getHeader("X-D1-Bookmark"))
    assertEquals(WorkerSession("a1", "r1"), vault.read()!!.session)
  }

  @Test fun `calls refused together renew it once`() = runBlocking {
    server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
      override fun dispatch(request: RecordedRequest) = when {
        request.path == "/api/auth/mobile/refresh" -> MockResponse().setBody("""{"access_token":"a1","refresh_token":"r1"}""")
        request.getHeader("Authorization") == "Bearer a1" -> MockResponse().setBody("{}")
        else -> MockResponse().setResponseCode(401)
      }
    }
    List(4) { async(Dispatchers.IO) { ask() } }.awaitAll()
    val paths = List(server.requestCount) { taken().path }
    assertEquals(1, paths.count { it == "/api/auth/mobile/refresh" })
  }

  @Test fun `only a 401 ends the session`() = runBlocking {
    answer(401)
    answer(503, "{}", "Retry-After" to "2")
    answer(503, "{}", "Retry-After" to "2")
    failsWith<ApiException> { ask() }
    assertEquals(SessionState(true, null), vault.sessionState())

    answer(401)
    answer(401)
    failsWith<SessionOverException> { ask() }
    assertEquals(SessionState(false, 77), vault.sessionState())
    val before = server.requestCount
    failsWith<SessionOverException> { ask() }
    assertEquals(before, server.requestCount)
  }

  @Test fun `a renewal nobody answered leaves the session as it was`() = runBlocking {
    server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
      override fun dispatch(request: RecordedRequest) = when (request.path) {
        "/api/auth/mobile/refresh" -> MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        else -> MockResponse().setResponseCode(401)
      }
    }
    failsWith<NoAnswerException> { ask() }
    assertEquals(SessionState(true, null), vault.sessionState())
    assertEquals(WorkerSession("a0", "r0"), vault.read()!!.session)
  }

  @Test fun `a 401 right after a renewal ends it too`() = runBlocking {
    answer(401)
    answer(200, """{"access_token":"a1","refresh_token":"r1"}""")
    answer(401)
    failsWith<SessionOverException> { ask() }
    assertEquals(SessionState(false, 77), vault.sessionState())
  }

  @Test fun `a sign-out while it is renewed leaves nothing behind`() = runBlocking {
    server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
      override fun dispatch(request: RecordedRequest): MockResponse {
        if (request.path != "/api/auth/mobile/refresh") return MockResponse().setResponseCode(401)
        vault.clear()
        return MockResponse().setBody("""{"access_token":"a1","refresh_token":"r1"}""")
      }
    }
    failsWith<SessionOverException> { ask() }
    assertNull(blobs.value)
  }

  @Test fun `reads what the server says about a pause`() = runBlocking {
    answer(503, """{"error":"dosya_writes_paused","code":"writes_paused","retry_after_s":30}""")
    failsWith<ApiException> { ask() }.let { assertTrue(it.writesPaused); assertEquals(30.0, it.retryAfterS!!, 0.0) }
    answer(503, """{"error":"Workspace is being moved"}""", "Retry-After" to "20")
    failsWith<ApiException> { ask() }.let { assertTrue(it.writesPaused); assertEquals(20.0, it.retryAfterS!!, 0.0) }
    answer(503, """{"code":"surface_disabled","retry_after":60}""", "Retry-After" to "60")
    assertFalse(failsWith<ApiException> { ask() }.writesPaused)
    answer(500, "<html>")
    failsWith<ApiException> { ask() }.let { assertFalse(it.writesPaused); assertEquals(500, it.status) }
    answer(403, "<html>", "cf-mitigated" to "challenge")
    assertEquals("edge_challenge", failsWith<ApiException> { ask() }.code)
  }

  @Test fun `sends the file as it was signed for, without the session`() = runBlocking {
    val bytes = patternBytes(200_000)
    answer(200, "")
    val url = server.url("/bucket/key?sig=1").toString()
    assertEquals(PutResult.Answered(200), api.put(url, mapOf("Content-Type" to "image/heic"), 200_000) { ByteArrayInputStream(bytes) })
    val r = taken()
    assertEquals("PUT", r.method)
    assertEquals("200000", r.getHeader("Content-Length"))
    assertNull(r.getHeader("Transfer-Encoding"))
    assertEquals("image/heic", r.getHeader("Content-Type"))
    assertNull(r.getHeader("Authorization"))
    assertNull(r.getHeader("X-Dosya-Device"))
    assertArrayEquals(bytes, r.body.readByteArray())
  }

  @Test fun `a file that changed or cannot be read is not the network's fault`() = runBlocking {
    val url = server.url("/k").toString()
    for (length in listOf(9, 11)) {
      assertEquals(PutResult.Unreadable, api.put(url, emptyMap(), 10) { ByteArrayInputStream(ByteArray(length)) })
    }
    assertEquals(PutResult.Unreadable, api.put(url, emptyMap(), 10) { throw IOException("gone") })
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
    assertEquals(PutResult.NoAnswer, api.put(server.url("/k").toString(), emptyMap(), 1) { ByteArrayInputStream(ByteArray(1)) })
  }

  @Test fun `a cancel ends a call that hangs`() = runBlocking {
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
    val call = launch(Dispatchers.IO) { ask() }
    taken()
    delay(50)
    withTimeout(1_000) { call.cancelAndJoin() }
  }
}
