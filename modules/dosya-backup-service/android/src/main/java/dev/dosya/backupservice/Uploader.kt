package dev.dosya.backupservice

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject

/** What a pass did, in files. */
internal class PassCounts {
  var uploaded = 0
  var deduped = 0
  var failed = 0
  var waited = 0
  var discovered = 0
  var skippedLarge = 0
  /** Rows it took in hand. */
  var planned = 0

  val moved: Boolean get() = uploaded + deduped + failed + waited + skippedLarge > 0
}

/** Ends the pass from anywhere in it. Rows still in hand only lose their lease. */
internal class PassEnd(
  val outcome: String,
  /** Something only JS can sort out. */
  val needsJs: Boolean = false,
  /** Leave the workspace to JS for a day. */
  val handOver: Boolean = false,
) : Exception(outcome)

/**
 * Sends the pending rows of one workspace: check, open, PUT, complete. Every
 * step is written to the ledger before the next, so a run may be killed
 * anywhere: the rows stay pending, and an upload that was under way is asked
 * about by the next run before anything is sent again.
 *
 * What a failure costs a row is [Outcomes]'s decision. A failure of a whole
 * call says nothing about the files in it, so it ends the pass uncharged.
 */
internal class Uploader(
  private val ledger: SqlLedger,
  private val api: WorkerApi,
  private val media: MediaSource,
  private val folders: Folders,
  private val config: WorkerConfig,
  private val counts: PassCounts,
  private val leaseUntil: Long,
  private val now: () -> Long,
  /** False once JS is there: checked before every file. */
  private val mayGoOn: () -> Boolean,
  /** The network, the charger and the heat are still as the user wants them: checked before every group. */
  private val stillAllowed: () -> Boolean,
) {
  /** JS has to look at something, though the pass can go on. */
  var needsJs = false
    private set

  /** Sent or known photos with a video in them, which JS takes out. */
  var motionPhotos = 0
    private set

  /** The server refused for the workspace: ends the pass once the batch is written down. */
  private var blocked = false

  private class Item(val row: LedgerRow, val file: MediaFile, val size: Long, val fingerprint: String, val hasVideo: Boolean) {
    val id get() = row.localId
    val mime = BackupPath.mime(row.filename, file.isVideo)
  }

  private class Opened(val item: Item, val sessionId: String, val url: String, val headers: Map<String, String>)

  private class Refusal(val item: Item, val outcome: Outcome, val code: String?, val text: String)

  suspend fun run() {
    // A row gets one try a run, whatever became of it.
    val seen = HashSet<String>()
    while (true) {
      goOn()
      val rows = ledger.pick(now()).filter { seen.add(it.localId) }
      if (rows.isEmpty()) return
      val ours = ledger.lease(rows.map { it.localId }, leaseUntil, now())
      val mine = rows.filter { it.localId in ours }
      counts.planned += mine.size
      for (batch in mine.chunked(BATCH)) {
        goOn()
        sendBatch(batch)
      }
    }
  }

  private fun goOn() {
    if (blocked) throw PassEnd(FAILED, needsJs = true, handOver = true)
    if (!mayGoOn()) throw PassEnd(STOPPED)
    if (!stillAllowed()) throw PassEnd(NativePass.POLICY)
  }

  private suspend fun sendBatch(rows: List<LedgerRow>) {
    val read = ArrayList<Item>()
    for (row in rows) {
      // Reading fifty files off a slow card takes a while, and none of it is
      // a place where a cancelled run would end by itself.
      currentCoroutineContext().ensureActive()
      if (!mayGoOn()) throw PassEnd(STOPPED)
      prepare(row)?.let { read.add(it) }
    }
    goOn()
    var items = finishEarlier(read)
    goOn()
    items = dropKnown(items)
    if (items.isEmpty()) return
    val opened = open(items)
    for (group in opened.chunked(GROUP)) {
      goOn()
      sendGroup(group)
    }
    goOn()
  }

  // MARK: The file

  /** Null when the row is done with for this run. */
  private suspend fun prepare(row: LedgerRow): Item? {
    val file = media.file(row.localId) ?: return unreadable(row)
    var size = file.size()
    if (size == 0L) {
      // The camera may still be writing it.
      delay(RESTAT_MS)
      size = file.size()
    }
    if (size < 0) return unreadable(row)
    if (size == 0L) {
      charge(row, "empty", "This file is empty on this device")
      return null
    }
    // The app adds rows without a size.
    if (size != row.size) ledger.setSize(row.localId, size)
    val limit = config.filters.maxBytes
    if (limit != null && size > limit) {
      if (ledger.skippedLarge(row.localId, size, limit)) counts.skippedLarge++
      return null
    }
    if (size > MAX_SINGLE_SHOT) {
      // JS sends it in parts; the ledger's own count of those asks for it.
      ledger.release(row.localId)
      return null
    }
    val item = try {
      val hasVideo = !file.isVideo && MotionPhoto.offset(file.read(0, MotionPhoto.HEADER_BYTES)) != null
      Item(row, file, size, Fingerprint.of(size, file::read), hasVideo)
    } catch (_: Exception) {
      return unreadable(row)
    }
    if (!item.hasVideo) ledger.pairChecked(row.localId)
    return item
  }

  private fun unreadable(row: LedgerRow): Item? {
    charge(row, "unreadable", UNREADABLE)
    return null
  }

  // MARK: The server

  /** Asks about uploads an earlier run opened for the same bytes. Returns what is still to be sent. */
  private suspend fun finishEarlier(items: List<Item>): List<Item> {
    val (known, others) = items.partition { it.row.sessionId != null }
    val (same, changed) = known.partition { it.row.fingerprint == it.fingerprint }
    changed.forEach { ledger.clearSession(it.id) }
    if (same.isEmpty()) return items
    val again = ArrayList<Item>()
    complete(same.map { it to it.row.sessionId!! }) { item, code ->
      val gone = code in SEND_AGAIN_CODES
      if (gone) {
        ledger.clearSession(item.id)
        again.add(item)
      }
      gone
    }
    return items.filter { it in others || it in changed || it in again }
  }

  /** Leaves out what the workspace has. */
  private suspend fun dropKnown(items: List<Item>): List<Item> {
    if (items.isEmpty()) return items
    val body = workspace().put("fingerprints", JSONArray(items.map { it.fingerprint }))
    val existing = call(items, "/api/backup/check", body).optJSONObject("existing") ?: throw PassEnd(FAILED)
    return items.filter { item ->
      val fileId = existing.textOrNull(item.fingerprint) ?: return@filter true
      if (stored(item, fileId)) counts.deduped++
      false
    }
  }

  private suspend fun open(items: List<Item>, again: Boolean = false): List<Opened> {
    val files = JSONArray()
    for (item in items) {
      val folderId = guarded(items) { folders.idFor(item.row.createdAt) }
      files.put(
        JSONObject()
          .put("client_ref", item.id)
          .put("file_name", item.row.filename)
          .put("file_size", item.size)
          .put("mime_type", item.mime)
          .put("folder_id", folderId),
      )
    }
    val answer = call(items, INIT_BATCH, workspace().put("files", files))
    val byId = items.associateBy { it.id }
    val left = items.mapTo(HashSet()) { it.id }
    val opened = ArrayList<Opened>()
    for (upload in answer.objects("uploads")) {
      val item = byId[upload.optString("client_ref")] ?: continue
      val sessionId = upload.textOrNull("session_id") ?: continue
      val url = upload.textOrNull("url") ?: continue
      if (!left.remove(item.id)) continue
      val headers = upload.optJSONObject("headers")?.let { h -> h.keys().asSequence().associateWith { h.getString(it) } } ?: emptyMap()
      val expiresAt = upload.numberOrNull("expires_at")?.toLong()
      // Before a byte is sent. Without the row there is nothing to send for:
      // the upload is left to run out.
      if (ledger.setSession(item.id, sessionId, item.fingerprint, headers["Content-Type"], expiresAt)) {
        opened.add(Opened(item, sessionId, url, headers))
      }
    }
    val lostFolder = ArrayList<Item>()
    for (r in answer.objects("refused")) {
      val item = byId[r.optString("client_ref")] ?: continue
      if (!left.remove(item.id)) continue
      val text = r.textOrNull("error") ?: "The upload was refused"
      val code = r.textOrNull("code")
      if (!again && text.contains(FOLDER_GONE)) {
        lostFolder.add(item)
        continue
      }
      settle(Refusal(item, Outcomes.classify(Source.INIT, code, null, text, r.numberOrNull("retry_after_s")), code, text))
    }
    // Neither opened nor refused.
    left.forEach { ledger.release(it) }
    if (lostFolder.isNotEmpty()) {
      lostFolder.forEach { folders.forget(it.row.createdAt) }
      opened.addAll(open(lostFolder, again = true))
    }
    return opened
  }

  private suspend fun sendGroup(group: List<Opened>) {
    val slots = Semaphore(PUTS_AT_ONCE)
    val refusals = coroutineScope {
      group.map { async { slots.withPermit { send(it) } } }.awaitAll()
    }
    val sent = group.filterIndexed { i, _ -> refusals[i] == null }
    // The bytes may have arrived although nobody said so, which is why these
    // keep their upload: the next run asks about it before sending again.
    group.zip(refusals).forEach { (upload, refusal) ->
      if (refusal != null) settle(refusal, upload.sessionId.takeIf { refusal.outcome.reason in MAY_HAVE_ARRIVED })
    }
    if (sent.isNotEmpty()) complete(sent.map { it.item to it.sessionId }) { _, _ -> false }
    val unanswered = refusals.count { it?.outcome?.reason == NO_ANSWER }
    if (sent.isEmpty() && unanswered >= PUTS_AT_ONCE) throw PassEnd(FAILED)
  }

  /** Null once storage has the file. */
  private suspend fun send(upload: Opened): Refusal? {
    val item = upload.item
    var result = api.put(upload.url, upload.headers, item.size, item.file::open)
    if (result == PutResult.Answered(Outcomes.EXPIRED_LINK_STATUS)) {
      val fresh = freshLink(upload)
      // Stored already: complete-direct names the file.
      if (fresh.stored) return null
      if (fresh.refusal != null) return fresh.refusal
      if (fresh.url != null) result = api.put(fresh.url, upload.headers + fresh.headers, item.size, item.file::open)
    }
    return when (result) {
      is PutResult.Answered -> {
        val status = result.status
        if (status in 200..299) return null
        val outcome = Outcomes.classify(Source.PUT, null, status, "HTTP $status")
        Refusal(item, outcome, "http_$status", "HTTP $status")
      }
      PutResult.NoAnswer -> {
        val outcome = Outcomes.classify(Source.PUT, null, 0, null)
        Refusal(item, outcome.copy(holdMs = Outcomes.SERVER_ERROR_HOLD_MS), null, "HTTP 0")
      }
      PutResult.Unreadable -> Refusal(item, Outcomes.classify(Source.STAGE, "unreadable"), "unreadable", UNREADABLE)
    }
  }

  private class Fresh(
    val url: String? = null,
    val headers: Map<String, String> = emptyMap(),
    val stored: Boolean = false,
    val refusal: Refusal? = null,
  )

  /** A new link for one that ran out. An empty answer leaves the 403 as it is. */
  private suspend fun freshLink(upload: Opened): Fresh {
    val answer = try {
      api.post("/api/upload/resign-direct", JSONObject().put("session_ids", JSONArray(listOf(upload.sessionId))))
    } catch (_: ApiException) {
      return Fresh()
    } catch (_: NoAnswerException) {
      return Fresh()
    }
    val refused = answer.objects("refused").firstOrNull { it.optString("session_id") == upload.sessionId }
    if (refused != null) {
      val code = refused.textOrNull("code")
      if (code == Outcomes.COMPLETED_CODE) return Fresh(stored = true)
      val text = refused.textOrNull("error") ?: "HTTP 403"
      return Fresh(refusal = Refusal(upload.item, Outcomes.classify(Source.RESIGN, code, null, text), code, text))
    }
    val signed = answer.objects("uploads").firstOrNull { it.optString("session_id") == upload.sessionId } ?: return Fresh()
    // Without the type, which the first answer had and storage wants again.
    val headers = signed.optJSONObject("headers")?.let { h -> h.keys().asSequence().associateWith { h.getString(it) } } ?: emptyMap()
    return Fresh(url = signed.textOrNull("url"), headers = headers)
  }

  /** Has the server register finished uploads. [handled] may take a refusal by its code for itself. */
  private suspend fun complete(uploads: List<Pair<Item, String>>, handled: (Item, String?) -> Boolean) {
    val sessions = JSONArray()
    for ((item, sessionId) in uploads) {
      sessions.put(
        JSONObject()
          .put("session_id", sessionId)
          .put("fingerprint", item.fingerprint)
          .put("source_created_at", item.row.createdAt)
          .put("source_modified_at", item.row.createdAt),
      )
    }
    val bySession = uploads.associateTo(HashMap()) { (item, sessionId) -> sessionId to item }
    val answer = call(uploads.map { it.first }, "/api/upload/complete-direct", JSONObject().put("sessions", sessions), bySession.entries.associate { it.value.id to it.key })
    for (done in answer.objects("completed")) {
      val item = bySession[done.optString("session_id")] ?: continue
      val fileId = done.textOrNull("file_id") ?: continue
      bySession.remove(done.optString("session_id"))
      if (stored(item, fileId)) counts.uploaded++
    }
    for (r in answer.objects("refused")) {
      val sessionId = r.optString("session_id")
      val item = bySession.remove(sessionId) ?: continue
      val code = r.textOrNull("code")
      if (handled(item, code)) continue
      val text = r.textOrNull("error") ?: "The upload was refused"
      val outcome = Outcomes.classify(Source.COMPLETE, code, null, text, r.numberOrNull("retry_after_s"))
      settle(Refusal(item, outcome, code, text), sessionId.takeIf { code in ASK_AGAIN_CODES })
    }
    // Not mentioned: the upload stays on the row for the next run.
    bySession.values.forEach { ledger.release(it.id) }
  }

  // MARK: Outcomes

  private fun stored(item: Item, fileId: String): Boolean {
    val changed = ledger.uploaded(item.id, fileId, item.fingerprint, item.size, now())
    if (changed && item.hasVideo) motionPhotos++
    return changed
  }

  private fun settle(r: Refusal, keepSession: String? = null) {
    val o = r.outcome
    if (o.verdict == Verdict.WAIT) {
      if (wait(r.item.id, o, r.text, keepSession)) counts.waited++
      return
    }
    // The table's word for it, but the status where storage gave nothing else.
    charge(r.item.row, if (o.reason == "unknown") r.code ?: o.reason else o.reason, r.text)
    // JS decides what a refusal of the server's means for the rest.
    if (o.verdict == Verdict.FATAL || r.code == null || !(r.code == "unreadable" || r.code.startsWith("http_"))) needsJs = true
    if (o.verdict == Verdict.FATAL && Outcomes.blocksWorkspace(r.code, r.text)) blocked = true
  }

  private fun wait(id: String, o: Outcome, text: String, keepSession: String?): Boolean {
    val at = now()
    return ledger.wait(id, o.reason, o.holdMs?.let { at + it }, text, at, keepSession)
  }

  private fun charge(row: LedgerRow, code: String, text: String) {
    if (ledger.charge(row.localId, code, text)) counts.failed++
  }

  private suspend fun call(items: List<Item>, path: String, body: JSONObject, sessions: Map<String, String> = emptyMap()): JSONObject =
    guarded(items, path, sessions) { api.post(path, body) }

  /** Turns the failure of a whole call into the end of the pass. */
  private suspend fun <T> guarded(items: List<Item>, path: String = "", sessions: Map<String, String> = emptyMap(), call: suspend () -> T): T =
    try {
      call()
    } catch (e: ApiException) {
      if (e.writesPaused) {
        // The one failure that puts the rows off: the server said until when.
        val hold = Outcomes.classify(Source.INIT, Outcomes.WRITES_PAUSED_CODE, e.status, e.message, e.retryAfterS)
        for (item in items) if (wait(item.id, hold, e.message ?: "", sessions[item.id])) counts.waited++
        throw PassEnd(PAUSED)
      }
      if (e.code == WorkerApi.SURFACE_DISABLED) throw PassEnd(PAUSED)
      if (e.status >= 500 || e.status == 429 || e.code == WorkerApi.EDGE_CHALLENGE) throw PassEnd(FAILED)
      // No route is the same answer from an older server.
      if (path == INIT_BATCH && (e.code == DIRECT_UNAVAILABLE || e.status == 404)) {
        throw PassEnd(UNAVAILABLE, needsJs = true, handOver = true)
      }
      throw PassEnd(FAILED, needsJs = true, handOver = Outcomes.blocksWorkspace(e.code, e.message))
    } catch (_: NoAnswerException) {
      throw PassEnd(FAILED)
    }

  private fun workspace() = JSONObject().put("workspace_id", config.workspaceId)

  private fun JSONObject.objects(key: String): List<JSONObject> {
    val list = optJSONArray(key) ?: return emptyList()
    return (0 until list.length()).mapNotNull { list.optJSONObject(it) }
  }

  companion object {
    /** MAX_SINGLE_SHOT in orchestrator.ts. */
    const val MAX_SINGLE_SHOT = 50L * 1024 * 1024
    const val BATCH = 50
    /** Registered together, so that a run that is killed has little left to ask about. */
    const val GROUP = 12
    const val PUTS_AT_ONCE = 3
    /** ZERO_SIZE_RESTAT_MS in scanner.ts. */
    const val RESTAT_MS = 1_500L

    // How a pass ended, as the run history has it.
    const val FAILED = "failed"
    const val STOPPED = "stopped"
    const val PAUSED = "skipped-paused"
    const val UNAVAILABLE = "skipped-unavailable"

    private const val INIT_BATCH = "/api/upload/init-batch"
    private const val DIRECT_UNAVAILABLE = "direct_unavailable"
    private const val FOLDER_GONE = "Destination folder not found"
    private const val UNREADABLE = "Could not read this item from the library"
    private const val NO_ANSWER = "no_answer"

    /** complete-direct has nothing of this upload: send the file as a new one. */
    private val SEND_AGAIN_CODES = setOf("not_uploaded", "not_found", "not_pending")
    /** It has the bytes, and registers them another time. */
    private val ASK_AGAIN_CODES = setOf("busy", "not_uploaded")
    private val MAY_HAVE_ARRIVED = setOf(NO_ANSWER, "server_error", "expired_link")
  }
}
