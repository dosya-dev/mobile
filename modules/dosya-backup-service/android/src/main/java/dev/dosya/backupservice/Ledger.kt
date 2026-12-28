package dev.dosya.backupservice

import java.util.Locale

/** A database with nothing but what [SqlLedger] needs. */
internal interface SqlDb {
  /** Rows of columns, as Long, String or null. Arguments are bound as text. */
  fun query(sql: String, vararg args: Any): List<List<Any?>>
  /** Returns how many rows changed. Arguments are Long, String or null. */
  fun change(sql: String, vararg args: Any?): Int
  fun <T> transaction(body: () -> T): T
  fun close()
}

/** A pending row the worker may send. */
internal data class LedgerRow(
  val localId: String,
  val filename: String,
  val size: Long,
  /** Unix seconds. */
  val createdAt: Long,
  val fingerprint: String?,
  /** An upload an earlier run opened for it and did not see the end of. */
  val sessionId: String?,
)

/** One line of the run history (backup_runs). */
internal data class RunRow(
  val workspaceName: String,
  val uploaded: Int,
  val deduped: Int,
  val skippedLarge: Int,
  val failed: Int,
  val endedAt: Long,
  val windowMs: Long,
  val planned: Int,
  val outcome: String,
)

/**
 * The app's ledger for one workspace, as the worker may use it: it moves
 * pending rows only, and only those it holds a lease on. The rules are the
 * ones of src/backup/ledger.ts. The tables are the app's; the worker never
 * makes or changes one.
 *
 * Times are epoch ms unless the name says otherwise.
 */
internal class SqlLedger(private val db: SqlDb, private val workspaceId: String) {
  /** False when the app has not made everything the worker needs yet. */
  fun ready(): Boolean {
    val columns = db.query(WorkerSql.ASSET_COLUMNS).mapNotNull { it.getOrNull(1) as? String }
    val tables = db.query(WorkerSql.TABLES).mapNotNull { it.firstOrNull() as? String }
    return columns.containsAll(NEEDED_COLUMNS) && tables.containsAll(NEEDED_TABLES)
  }

  fun state(key: String): String? = db.query(WorkerSql.STATE_GET, key).firstOrNull()?.get(0) as? String

  fun setState(key: String, value: String) {
    db.change(WorkerSql.STATE_SET, key, value)
  }

  fun newestCreatedAtS(nowS: Long): Long? =
    db.query(WorkerSql.NEWEST_CREATED_AT, workspaceId, nowS).firstOrNull()?.get(0) as? Long

  /** Rows the app's runs left as failed with tries left, by local id. */
  fun failed(): List<String> = db.query(WorkerSql.FAILED, workspaceId).mapNotNull { it[0] as? String }

  /** Their next try. The tries they had stay on them. */
  fun reopen(ids: List<String>): Unit = db.transaction {
    ids.forEach { db.change(WorkerSql.REOPEN, workspaceId, it) }
  }

  /** Returns how many of them are new. */
  fun discover(items: List<MediaItem>): Int = db.transaction {
    items.sumOf { db.change(WorkerSql.DISCOVER, workspaceId, it.id, it.name, it.size, it.createdAtS, it.mime) }
  }

  fun pick(now: Long): List<LedgerRow> = db.query(WorkerSql.PICK, workspaceId, now, now).map { r ->
    LedgerRow(
      localId = r[0] as String,
      filename = r[1] as? String ?: "",
      size = r[2] as? Long ?: 0L,
      createdAt = r[3] as? Long ?: 0L,
      fingerprint = r[6] as? String,
      sessionId = r[7] as? String,
    )
  }

  /** Pending rows only JS can send. */
  fun countForJs(now: Long): Int = count(WorkerSql.COUNT_FOR_JS, workspaceId, now)

  fun countPlannable(now: Long): Int = count(WorkerSql.COUNT_PLANNABLE, workspaceId, now)

  /** The ids it got; the others are somebody else's by now. */
  fun lease(ids: List<String>, until: Long, now: Long): Set<String> = db.transaction {
    ids.filterTo(HashSet()) { db.change(WorkerSql.LEASE, until, workspaceId, it, now) > 0 }
  }

  fun release(id: String) {
    db.change(WorkerSql.RELEASE, workspaceId, id)
  }

  fun releaseAll() {
    db.change(WorkerSql.RELEASE_ALL)
  }

  fun setSize(id: String, size: Long) {
    db.change(WorkerSql.SET_SIZE, size, workspaceId, id)
  }

  /** There is no video in it for JS to take out. */
  fun pairChecked(id: String) {
    db.change(WorkerSql.PAIR_CHECKED, workspaceId, id)
  }

  /** Before the file is sent: a run that is killed right after it can then ask for the upload. */
  fun setSession(id: String, sessionId: String, fingerprint: String, contentType: String?, expiresAtS: Long?): Boolean =
    db.change(WorkerSql.SET_SESSION, sessionId, fingerprint, contentType, expiresAtS, workspaceId, id) > 0

  fun clearSession(id: String) {
    db.change(WorkerSql.CLEAR_SESSION, workspaceId, id)
  }

  // The four ends of a row in a run. False: the row went elsewhere, and does
  // not count.

  fun uploaded(id: String, fileId: String, fingerprint: String, size: Long, now: Long): Boolean =
    db.change(WorkerSql.UPLOADED, fileId, fingerprint, size, now, workspaceId, id) > 0

  fun skippedLarge(id: String, size: Long, maxBytes: Long): Boolean =
    db.change(WorkerSql.SKIPPED_LARGE, size, String.format(Locale.ROOT, LARGER_THAN, maxBytes), workspaceId, id) > 0

  /** Uncharged. [keepSession]: the upload to ask about again next time. */
  fun wait(id: String, reason: String, until: Long?, text: String, now: Long, keepSession: String? = null): Boolean =
    db.transaction {
      val changed = db.change(WorkerSql.WAIT, reason, until, reason, text, now, keepSession, workspaceId, id) > 0
      if (changed) db.change(WorkerSql.WAIT_LIMIT, GAVE_UP, workspaceId, id, now - WAIT_LIMIT_AGE_MS)
      changed
    }

  fun charge(id: String, code: String, text: String): Boolean =
    db.change(WorkerSql.CHARGE, text, code, workspaceId, id) > 0

  fun folder(path: String, now: Long): String? =
    db.query(WorkerSql.FOLDER_GET, workspaceId, path, now - FOLDER_MAX_AGE_MS).firstOrNull()?.get(0) as? String

  fun putFolder(path: String, folderId: String, now: Long) {
    db.change(WorkerSql.FOLDER_PUT, workspaceId, path, folderId, now)
  }

  fun forgetFolder(path: String) {
    db.change(WorkerSql.FOLDER_DELETE, workspaceId, path)
  }

  fun recordRun(run: RunRow) {
    db.change(
      WorkerSql.RECORD_RUN,
      "run_native_${run.endedAt}", run.workspaceName, run.uploaded.toLong(), run.deduped.toLong(),
      run.skippedLarge.toLong(), run.failed.toLong(), run.endedAt / 1000, run.windowMs,
      // settled is what the app's "last background run" line reads.
      run.uploaded.toLong(), run.planned.toLong(), 0L, run.outcome,
    )
  }

  private fun count(sql: String, vararg args: Any): Int = (db.query(sql, *args).firstOrNull()?.get(0) as? Long ?: 0L).toInt()

  companion object {
    // WORKER_STATE_KEYS, nativeWatermarkKey, nativeAddedKey and nativeUnavailableKey in ledger.ts.
    const val LAST_JS_WINDOW_AT = "android_js_last_window_at"
    const val JS_REQUESTED = "android_js_requested"
    fun watermarkKey(workspaceId: String) = "android_native_watermark_ms_$workspaceId"
    fun addedKey(workspaceId: String) = "android_native_added_ms_$workspaceId"
    fun unavailableKey(workspaceId: String) = "android_native_unavailable_until_$workspaceId"

    const val FOLDER_MAX_AGE_MS = 24 * 60 * 60_000L
    const val WAIT_LIMIT_AGE_MS = 7 * 24 * 60 * 60_000L

    // In English, as the app's own are in the English catalog: the screen
    // words a failure from its code.
    const val GAVE_UP = "Gave up after repeated failures"
    private const val LARGER_THAN = "Larger than your %d byte limit"

    val NEEDED_COLUMNS = listOf(
      "status", "attempts", "fingerprint", "remote_file_id", "error_code", "waiting_reason", "waiting_until", "wait_count",
      "first_wait_at", "lease_owner", "lease_until", "uploaded_at", "content_type", "session_id", "expires_at", "size",
      "filename", "created_at", "last_error", "mp_session", "pair_checked",
    )
    val NEEDED_TABLES = listOf("backup_ext_state", "backup_folder_cache")
  }
}
