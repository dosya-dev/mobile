package dev.dosya.backupservice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

/** A whole pass, against a server that behaves as the API and the storage behind it do. */
class NativePassTest {
  private val server = MockWebServer()
  private val db = MemoryDb()
  private val media = MemoryMedia()
  private val vault = ConfigVault(MemoryBlobs())
  private val calls = Collections.synchronizedList(ArrayList<Pair<String, String>>())
  private var allowed = true
  private var mayGoOn: () -> Boolean = { true }
  private var stillAllowed: () -> Boolean = { true }

  // The server's side.
  private val stored = Collections.synchronizedSet(HashSet<String>())
  private val existing = HashMap<String, String>()
  private var onCall: (path: String, body: JSONObject) -> MockResponse? = { _, _ -> null }
  private var onPut: (session: String, fresh: Boolean) -> MockResponse? = { _, _ -> null }
  private var onOpen: (file: JSONObject) -> JSONObject? = { null }
  private var onComplete: (session: String) -> JSONObject? = { null }
  private val putting = AtomicInteger()
  private var mostPuts = 0

  @Before fun start() {
    server.dispatcher = object : Dispatcher() {
      override fun dispatch(request: RecordedRequest): MockResponse = serve(request)
    }
    server.start()
    configure()
    db.state[SqlLedger.LAST_JS_WINDOW_AT] = "${System.currentTimeMillis() - 1000}"
  }

  @After fun stop() = server.shutdown()

  private fun configure(maxBytes: Long? = null) =
    vault.set(configJson(base = server.url("/").toString(), maxBytes = maxBytes).toString())

  private fun reply(body: JSONObject, status: Int = 200) = MockResponse().setResponseCode(status).setBody(body.toString())

  private fun serve(request: RecordedRequest): MockResponse {
    val url = request.requestUrl!!
    val path = url.encodedPath
    if (request.method == "PUT") {
      val session = url.pathSegments.last()
      calls.add("PUT" to session)
      synchronized(this) { mostPuts = maxOf(mostPuts, putting.incrementAndGet()) }
      Thread.sleep(15)
      putting.decrementAndGet()
      onPut(session, url.queryParameter("fresh") != null)?.let { return it }
      stored.add(session)
      return MockResponse()
    }
    val body = JSONObject(request.body.readUtf8())
    calls.add(path to body.toString())
    onCall(path, body)?.let { return it }
    return when (path) {
      "/api/folders" -> reply(JSONObject().put("folder", JSONObject().put("id", "fld")), 201)
      "/api/backup/check" -> reply(JSONObject().put("existing", JSONObject(existing as Map<*, *>)))
      "/api/upload/init-batch" -> {
        val uploads = JSONArray()
        val refused = JSONArray()
        for (file in body.getJSONArray("files").objects()) {
          val ref = file.getString("client_ref")
          val refusal = onOpen(file)
          if (refusal != null) refused.put(refusal.put("client_ref", ref))
          else uploads.put(
            JSONObject().put("client_ref", ref).put("session_id", "s-$ref").put("url", server.url("/bucket/s-$ref").toString())
              .put("headers", JSONObject().put("Content-Type", file.getString("mime_type"))).put("expires_at", 2_000_000_000L),
          )
        }
        reply(JSONObject().put("uploads", uploads).put("refused", refused), 201)
      }
      "/api/upload/resign-direct" -> {
        val session = body.getJSONArray("session_ids").getString(0)
        val fresh = JSONObject().put("session_id", session).put("url", server.url("/bucket/$session?fresh=1").toString()).put("headers", JSONObject())
        reply(JSONObject().put("uploads", JSONArray(listOf(fresh))).put("refused", JSONArray()))
      }
      "/api/upload/complete-direct" -> {
        val completed = JSONArray()
        val refused = JSONArray()
        for (entry in body.getJSONArray("sessions").objects()) {
          val session = entry.getString("session_id")
          val refusal = onComplete(session)
            ?: if (session in stored) null else JSONObject().put("code", "not_uploaded").put("error", "Not there yet")
          if (refusal != null) refused.put(refusal.put("session_id", session))
          else completed.put(JSONObject().put("session_id", session).put("file_id", "file-$session"))
        }
        reply(JSONObject().put("completed", completed).put("refused", refused))
      }
      else -> MockResponse().setResponseCode(404)
    }
  }

  private fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }
  private fun no(error: String, code: String? = null) = JSONObject().put("error", error).put("code", code ?: JSONObject.NULL)
  private fun count(path: String) = calls.count { it.first == path }

  private fun photo(id: String, bytes: Int = 10 + id.hashCode().mod(1000), change: MemoryDb.Row.() -> Unit = {}): MemoryDb.Row {
    media.files[id] = BytesFile(patternBytes(bytes))
    return db.row(id) { createdAt = 1_790_000_000; change() }
  }

  private fun fingerprint(id: String) = media.files[id]!!.let { Fingerprint.of(it.size(), it::read) }

  private fun pass(): NativePass {
    val config = vault.read()!!
    return NativePass(SqlLedger(db, "w1"), WorkerApi(vault, config), media, config, { allowed }, { mayGoOn() }, { stillAllowed() }, { _, _ -> })
  }

  private suspend fun run(ms: Long = 20_000, stop: CompletableDeferred<Unit> = CompletableDeferred()): PassResult {
    val at = System.currentTimeMillis()
    return pass().run(stop, at + ms, at + ms)
  }

  private companion object {
    /** The server's own words, which name neither a quota nor a limit. */
    const val FULL = "You've used 10 GB of 10 GB across all your workspaces. Empty the trash to free up space, or upgrade your plan for more storage."
  }

  private fun assertNothingHeld() = assertTrue(db.rows.values.none { it.owner == "worker" })

  @Test fun `finds, checks, sends and registers, without JS`() = runBlocking {
    (1..60).forEach { photo("p$it") }
    media.files["new"] = BytesFile(patternBytes(33))
    media.items = listOf(MediaItem("new", "new.HEIC", 33, System.currentTimeMillis() - 5, "image/heic"))
    existing[fingerprint("p7")] = "file-old"

    val r = run()
    assertNull(r.js)
    assertEquals("ran", r.outcome)
    val same = (1..60).count { fingerprint("p$it") == fingerprint("p7") }
    assertEquals(NativePassReport(61 - same, same, 0, 0, 1, r.report!!.ms), r.report)
    assertTrue(db.rows.values.all { it.status == "uploaded" && it.owner == null && it.session == null })
    assertEquals("file-old", db.rows["p7"]!!.remoteFileId)
    assertEquals("file-s-new", db.rows["new"]!!.remoteFileId)
    assertTrue(mostPuts in 2..3)
    assertTrue(calls.filter { it.first == "/api/upload/init-batch" }.all { JSONObject(it.second).getJSONArray("files").length() <= 50 })
    // Every folder is asked for once, and from then on known.
    assertEquals(db.folders.size, count("/api/folders"))
    val sent = JSONObject(calls.first { it.first == "/api/upload/complete-direct" }.second).getJSONArray("sessions").getJSONObject(0)
    assertEquals(1_790_000_000, sent.getInt("source_created_at"))
    assertEquals(sent.getInt("source_created_at"), sent.getInt("source_modified_at"))
    // id, workspace, uploaded, deduped, skipped, failed, at, ms, settled, planned, queued, outcome
    val row = db.runs.single()
    assertEquals(listOf("Personal", (61 - same).toLong(), same.toLong(), 0L, 0L), row.subList(1, 6))
    assertEquals(listOf((61 - same).toLong(), 61L, 0L, "ran"), row.subList(8, 12))
  }

  @Test fun `with nothing to do it says so and leaves JS alone`() = runBlocking {
    val r = run()
    assertEquals(PassResult(null, r.report, "skipped-idle"), r)
    assertEquals("skipped-idle", db.runs.single().last())
    assertTrue(calls.isEmpty())
  }

  @Test fun `JS is needed once a day, for what only it can send, and when it asked`() = runBlocking {
    db.state.remove(SqlLedger.LAST_JS_WINDOW_AT)
    assertEquals("daily", run().js)
    db.state[SqlLedger.LAST_JS_WINDOW_AT] = "${System.currentTimeMillis()}"
    db.row("big") { size = Uploader.MAX_SINGLE_SHOT + 1 }
    assertEquals("requested", run().js)
    assertEquals("1", db.state[SqlLedger.JS_REQUESTED])
    assertNull(db.rows["big"]!!.owner)
  }

  @Test fun `gives JS its part of the run when it is already known to be needed`() = runBlocking {
    db.state[SqlLedger.JS_REQUESTED] = "1"
    photo("a")
    onCall = { _, _ -> MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
    val at = System.currentTimeMillis()
    val r = pass().run(CompletableDeferred(), at + 60_000, at + 200)
    assertEquals("deadline", r.outcome)
    // Longer than any request can take that was under way at the end.
    assertEquals(at + 200 + 10 * 60_000, db.lastLease)
    assertEquals("requested", r.js)
  }

  @Test fun `the user's rules and a workspace left to JS keep it from starting`() = runBlocking {
    photo("a")
    allowed = false
    assertEquals(PassResult(null, null, "skipped-policy"), run())
    allowed = true
    db.state["android_native_unavailable_until_w1"] = "${System.currentTimeMillis() + 60_000}"
    assertEquals(PassResult("workspace-left-to-js", null, "skipped-unavailable"), run())
    assertTrue(calls.isEmpty() && db.runs.isEmpty())
  }

  @Test fun `files that are gone or empty are charged, and one try a run`() = runBlocking {
    db.row("gone")
    photo("empty", 0)
    val late = photo("late", 40)
    (media.files["late"] as BytesFile).sizes.add(0)
    val r = run()
    assertEquals(2, r.report!!.failed)
    assertEquals(listOf("unreadable", 1L, "pending"), db.rows["gone"]!!.let { listOf(it.code, it.attempts, it.status) })
    assertEquals(listOf("empty", 1L, "pending"), db.rows["empty"]!!.let { listOf(it.code, it.attempts, it.status) })
    assertEquals("uploaded", late.status)
    assertEquals(40L, late.size)
  }

  @Test fun `a file over the user's limit is left out, one too big for a single PUT is JS's`() = runBlocking {
    configure(maxBytes = 100)
    val over = photo("over", 101)
    run()
    assertEquals("skipped_large", over.status)
    assertEquals("Larger than your 100 byte limit", over.error)
    configure()
    val big = photo("big", 5)
    (media.files["big"] as BytesFile).sizes.addAll(List(2) { Uploader.MAX_SINGLE_SHOT + 1 })
    assertEquals("requested", run().js)
    assertEquals(listOf("pending", 0L), listOf(big.status, big.attempts))
  }

  @Test fun `refusals wait, are charged, or stop the workspace`() = runBlocking {
    listOf("busy", "bad", "large", "ok").forEach { photo(it) }
    onOpen = {
      when (it.getString("client_ref")) {
        "busy" -> no("Busy", "busy").put("retry_after_s", 5)
        "bad" -> no("Locked", "backup_locked")
        "large" -> no("File too large for this plan")
        else -> null
      }
    }
    val r = run()
    assertEquals("ran", r.outcome)
    assertEquals("requested", r.js)
    assertEquals(listOf(1, 2, 1), r.report!!.let { listOf(it.uploaded, it.failed, it.waited) })
    val busy = db.rows["busy"]!!
    assertEquals(listOf("busy", 0L, 1L), listOf(busy.reason, busy.attempts, busy.waits))
    assertTrue(busy.until!! - System.currentTimeMillis() in 1..5_000)
    assertEquals(listOf("backup_locked", 1L), db.rows["bad"]!!.let { listOf(it.code, it.attempts) })
    assertNull(db.state["android_native_unavailable_until_w1"])

    (1..60).forEach { photo("q$it") }
    onOpen = { no(FULL, "quota_exceeded") }
    val full = run()
    assertEquals("failed", full.outcome)
    // The batch the server answered for, and no more.
    assertEquals(50, full.report!!.failed)
    assertNotNull(db.state["android_native_unavailable_until_w1"])
    assertNothingHeld()
  }

  @Test fun `an account that fills up while files are sent stops there`() = runBlocking {
    (1..60).forEach { photo("p$it") }
    onComplete = { no(FULL, "quota") }
    val r = run()
    assertEquals("failed", r.outcome)
    assertEquals("requested", r.js)
    assertEquals(Uploader.GROUP, r.report!!.failed)
    assertEquals(Uploader.GROUP, count("PUT"))
    assertNotNull(db.state["android_native_unavailable_until_w1"])
    assertEquals("workspace-left-to-js", run().js)
    assertNothingHeld()
  }

  @Test fun `a file that only ever waits becomes a failure the user sees`() = runBlocking {
    val week = 7 * 24 * 3_600_000L
    val old = photo("old") { waits = 50; firstWait = System.currentTimeMillis() - week }
    val recent = photo("recent") { waits = 50; firstWait = System.currentTimeMillis() - week + 60_000 }
    onOpen = { no("Busy", "busy") }
    run()
    assertEquals(listOf("error", "Gave up after repeated failures", 0L, 51L), listOf(old.status, old.error, old.attempts, old.waits))
    assertEquals(listOf("pending", "busy", 51L), listOf(recent.status, recent.reason, recent.waits))
  }

  @Test fun `what the app left as failed is tried again, for the tries it has left`() = runBlocking {
    val failed = photo("7") { status = "error"; attempts = 2 }
    val bad = photo("8") { status = "error"; attempts = 4 }
    val done = photo("9") { status = "error"; attempts = 5 }
    onOpen = { no("Locked", "backup_locked").takeIf { _ -> it.getString("client_ref") == "8" } }
    run()
    assertEquals(listOf("uploaded", 2L), listOf(failed.status, failed.attempts))
    assertEquals(listOf("error", 5L), listOf(bad.status, bad.attempts))
    assertEquals(listOf("error", 5L), listOf(done.status, done.attempts))
    assertEquals(2, db.runs.single()[9].toString().toInt())
  }

  @Test fun `the video of a Motion Photo is JS's, once nothing else is left`() = runBlocking {
    val vectors = JSONObject(appSource("src/backup/testing/motionPhotoVectors.json")).getJSONArray("vectors").objects()
    val header = java.util.Base64.getDecoder().decode(vectors.first { !it.isNull("offset") }.getString("header"))
    val plain = photo("plain")
    val clip = photo("clip")
    media.files["clip"] = BytesFile(patternBytes(80), isVideo = true)
    assertNull(run().js)
    assertEquals(listOf(true, true), listOf(plain.pairChecked, clip.pairChecked))
    val motion = photo("motion")
    media.files["motion"] = BytesFile(header + patternBytes(200))
    assertEquals("requested", run().js)
    assertEquals(listOf("uploaded", false), listOf(motion.status, motion.pairChecked))
  }

  @Test fun `off Wi-Fi or unplugged half way it ends, and JS is not loaded for it`() = runBlocking {
    (1..60).forEach { photo("p$it") }
    stillAllowed = { count("/api/upload/complete-direct") == 0 }
    val r = run()
    assertEquals(PassResult(null, r.report, "skipped-policy"), r)
    assertEquals(Uploader.GROUP, r.report!!.uploaded)
    assertNothingHeld()
    // Before anything was sent too.
    stillAllowed = { false }
    assertEquals(PassResult(null, null, "skipped-policy"), run().copy(report = null))
  }

  @Test fun `a host that appears while files are read is not kept waiting for the batch`() = runBlocking {
    (1..40).forEach { photo("p$it") }
    val asked = AtomicInteger()
    mayGoOn = { asked.incrementAndGet() < 8 }
    assertEquals("handed-over", run().js)
    assertTrue(calls.isEmpty())
    assertNothingHeld()
  }

  @Test fun `a workspace without direct uploads is left to JS for a day, uncharged`() = runBlocking {
    for (answer in listOf(reply(no("Not available", "direct_unavailable"), 400), MockResponse().setResponseCode(404))) {
      db.state.remove("android_native_unavailable_until_w1")
      val row = photo("a")
      onCall = { path, _ -> answer.takeIf { path == "/api/upload/init-batch" } }
      val r = run()
      assertEquals("skipped-unavailable", r.outcome)
      assertEquals("requested", r.js)
      assertEquals(listOf(0L, 0L, "pending", null), listOf(row.attempts, row.waits, row.status, row.owner))
      assertTrue(db.state["android_native_unavailable_until_w1"]!!.toLong() > System.currentTimeMillis() + 23 * 3_600_000)
    }
  }

  @Test fun `a pause puts the rows off, an outage does not touch them`() = runBlocking {
    val a = photo("a")
    onCall = { path, _ -> reply(no("dosya_writes_paused", "writes_paused").put("retry_after_s", 30), 503).takeIf { path == "/api/upload/init-batch" } }
    assertEquals("skipped-paused", run().outcome)
    assertEquals(listOf("writes_paused", 0L), listOf(a.reason, a.attempts))
    assertTrue(a.until!! > System.currentTimeMillis())
    val b = photo("b")
    onCall = { _, _ -> MockResponse().setResponseCode(502) }
    val r = run()
    assertEquals("failed", r.outcome)
    assertEquals("nothing-moved", r.js)
    assertEquals(listOf(0L, 0L, null), listOf(b.attempts, b.waits, b.owner))
  }

  @Test fun `an expired link is renewed once`() = runBlocking {
    val a = photo("a")
    val b = photo("b")
    onPut = { session, fresh -> MockResponse().setResponseCode(403).takeIf { session == "s-b" || !fresh } }
    run()
    assertEquals("uploaded", a.status)
    assertEquals(listOf("pending", "expired_link", 0L, "s-b"), listOf(b.status, b.reason, b.attempts, b.session))
    assertEquals(4, count("PUT"))
  }

  @Test fun `storage failures wait or are charged by what they say`() = runBlocking {
    val a = photo("a")
    val b = photo("b")
    onPut = { session, _ -> MockResponse().setResponseCode(if (session == "s-a") 500 else 400) }
    val r = run()
    assertEquals(listOf("server_error", 0L), listOf(a.reason, a.attempts))
    assertTrue(a.until!! > System.currentTimeMillis() + 14 * 60_000)
    assertEquals(listOf("http_400", "HTTP 400", 1L, null), listOf(b.code, b.error, b.attempts, b.session))
    assertEquals(listOf(1, 1), r.report!!.let { listOf(it.waited, it.failed) })
  }

  @Test fun `an upload that was under way is asked about before it is sent again`() = runBlocking {
    val there = photo("there") { session = "s-there" }
    val lost = photo("lost") { session = "s-lost" }
    val edited = photo("edited") { session = "s-was"; fingerprint = "other" }
    val busy = photo("busy") { session = "s-busy" }
    listOf(there, lost, busy).forEach { it.fingerprint = fingerprint(it.id) }
    stored.add("s-there")
    onComplete = { no("Try again", "busy").takeIf { _ -> it == "s-busy" } }
    val r = run()
    assertEquals(3, r.report!!.uploaded)
    assertEquals(setOf("s-lost", "s-edited"), calls.filter { it.first == "PUT" }.map { it.second }.toSet())
    assertEquals(listOf("file-s-there", "uploaded", "uploaded"), listOf(there.remoteFileId, lost.status, edited.status))
    assertEquals(listOf("pending", "busy", "s-busy", 0L), listOf(busy.status, busy.reason, busy.session, busy.attempts))
  }

  @Test fun `a folder that is gone is looked up again, once`() = runBlocking {
    val a = photo("a")
    val path = BackupPath.folder("Pixel 9", a.createdAt)
    db.folders[path] = "old"
    onOpen = { no("Destination folder not found").takeIf { _ -> it.getString("folder_id") == "old" } }
    run()
    assertEquals("uploaded", a.status)
    assertEquals("fld", db.folders[path])
    assertEquals(1, count("/api/folders"))
    onOpen = { no("Destination folder not found") }
    val b = photo("b")
    run()
    assertEquals(listOf("pending", 0L, 1L), listOf(b.status, b.attempts, b.waits))
  }

  @Test fun `a session that ended asks for JS and charges nothing`() = runBlocking {
    val a = photo("a")
    onCall = { _, _ -> MockResponse().setResponseCode(401) }
    val r = run()
    assertEquals("skipped-auth", r.outcome)
    assertEquals("requested", r.js)
    assertEquals(listOf(0L, 0L, null), listOf(a.attempts, a.waits, a.owner))
    assertEquals(false, vault.sessionState().present)
  }

  @Test fun `stops in the middle of a PUT when the app wants the ledger`() = runBlocking {
    val a = photo("a")
    onPut = { _, _ -> MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
    val stop = CompletableDeferred<Unit>()
    val running = async(Dispatchers.IO) { run(stop = stop) }
    while (count("PUT") == 0) delay(10)
    stop.complete(Unit)
    val r = withTimeout(1_500) { running.await() }
    assertEquals("stopped", r.outcome)
    assertEquals("handed-over", r.js)
    // The upload stays on the row: the next run asks about it.
    assertEquals(listOf("pending", 0L, 0L, null, "s-a"), listOf(a.status, a.attempts, a.waits, a.owner, a.session))
    assertEquals("stopped", db.runs.single().last())
  }

  @Test fun `a stop by the system leaves the rows free as well`() = runBlocking {
    val a = photo("a")
    onPut = { _, _ -> MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
    val running = launch(Dispatchers.IO) { run() }
    while (count("PUT") == 0) delay(10)
    withTimeout(1_500) { running.cancelAndJoin() }
    assertEquals(listOf("pending", 0L, null), listOf(a.status, a.attempts, a.owner))
    assertEquals("stopped", db.runs.single().last())
  }

  @Test fun `a JS host that appears ends it before the next batch`() = runBlocking {
    (1..60).forEach { photo("p$it") }
    mayGoOn = { count("/api/upload/complete-direct") == 0 }
    val r = run()
    assertEquals("stopped", r.outcome)
    assertEquals("handed-over", r.js)
    assertEquals(Uploader.GROUP, r.report!!.uploaded)
    assertNothingHeld()
  }

  @Test fun `a ledger that breaks leaves the run to JS`() = runBlocking {
    photo("a")
    db.failOn = WorkerSql.PICK
    val r = run()
    assertEquals("failed", r.outcome)
    assertEquals("requested", r.js)
  }
}
