package dev.dosya.backupservice

/**
 * Every statement the worker runs on the app's ledger. The same texts are in
 * src/backup/testing/workerStatements.json, where a JS test runs them on the
 * tables the app creates and WorkerSqlTest compares them with these: change
 * them there first.
 *
 * No RETURNING and no UPSERT: the oldest supported Android has SQLite 3.9.
 * A SELECT's arguments are bound as text, hence the casts.
 */
internal object WorkerSql {
  const val ASSET_COLUMNS =
    "PRAGMA table_info(backup_assets)"

  const val TABLES =
    "SELECT name FROM sqlite_master WHERE type = 'table'"

  const val STATE_GET =
    "SELECT value FROM backup_ext_state WHERE key = ?"

  const val STATE_SET =
    "INSERT OR REPLACE INTO backup_ext_state (key, value) VALUES (?, ?)"

  const val STATE_DELETE =
    "DELETE FROM backup_ext_state WHERE key = ?"

  const val NEWEST_CREATED_AT =
    "SELECT MAX(created_at) FROM backup_assets WHERE workspace_id = ? AND created_at <= CAST(? AS " +
      "INTEGER)"

  const val FAILED =
    "SELECT local_id FROM backup_assets WHERE workspace_id = ? AND status = 'error' AND attempts < 5 " +
      "AND wait_count <= 50 ORDER BY attempts ASC, created_at ASC, local_id ASC LIMIT 200"

  const val REOPEN =
    "UPDATE backup_assets SET status = 'pending', waiting_reason = NULL, waiting_until = NULL WHERE " +
      "workspace_id = ? AND local_id = ? AND status = 'error' AND attempts < 5"

  const val DISCOVER =
    "INSERT OR IGNORE INTO backup_assets (workspace_id, local_id, filename, size, created_at, " +
      "content_type) VALUES (?, ?, ?, ?, ?, ?)"

  const val PICK =
    "SELECT local_id, filename, size, created_at, attempts, content_type, fingerprint, session_id FROM " +
      "backup_assets WHERE workspace_id = ? AND status = 'pending' AND attempts < 5 AND (waiting_until IS " +
      "NULL OR waiting_until <= CAST(? AS INTEGER)) AND NOT (COALESCE(lease_owner, 'worker') <> 'worker' " +
      "AND COALESCE(lease_until, 0) > CAST(? AS INTEGER)) AND size <= 52428800 AND mp_session IS NULL AND " +
      "local_id NOT LIKE '%#video' ORDER BY attempts ASC, created_at ASC, local_id ASC LIMIT 200"

  const val COUNT_FOR_JS =
    "SELECT COUNT(*) FROM backup_assets WHERE workspace_id = ? AND status = 'pending' AND attempts < 5 " +
      "AND (waiting_until IS NULL OR waiting_until <= CAST(? AS INTEGER)) AND (size > 52428800 OR " +
      "mp_session IS NOT NULL OR local_id LIKE '%#video')"

  const val COUNT_PLANNABLE =
    "SELECT COUNT(*) FROM backup_assets WHERE workspace_id = ? AND status = 'pending' AND attempts < 5 " +
      "AND (waiting_until IS NULL OR waiting_until <= CAST(? AS INTEGER))"

  const val LEASE =
    "UPDATE backup_assets SET lease_owner = 'worker', lease_until = ? WHERE workspace_id = ? AND local_id " +
      "= ? AND status = 'pending' AND NOT (COALESCE(lease_owner, 'worker') <> 'worker' AND " +
      "COALESCE(lease_until, 0) > ?)"

  const val RELEASE =
    "UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL WHERE workspace_id = ? AND local_id " +
      "= ? AND lease_owner = 'worker'"

  const val RELEASE_ALL =
    "UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL WHERE lease_owner = 'worker'"

  const val SET_SIZE =
    "UPDATE backup_assets SET size = ? WHERE workspace_id = ? AND local_id = ? AND lease_owner = 'worker'"

  const val PAIR_CHECKED =
    "UPDATE backup_assets SET pair_checked = 1 WHERE workspace_id = ? AND local_id = ? AND lease_owner " +
      "= 'worker'"

  const val SET_SESSION =
    "UPDATE backup_assets SET session_id = ?, fingerprint = ?, content_type = ?, expires_at = ? WHERE " +
      "workspace_id = ? AND local_id = ? AND status = 'pending' AND lease_owner = 'worker'"

  const val CLEAR_SESSION =
    "UPDATE backup_assets SET session_id = NULL, expires_at = NULL WHERE workspace_id = ? AND local_id = " +
      "? AND status = 'pending' AND lease_owner = 'worker'"

  const val UPLOADED =
    "UPDATE backup_assets SET status = 'uploaded', remote_file_id = ?, fingerprint = ?, size = ?, " +
      "uploaded_at = ?, last_error = NULL, error_code = NULL, waiting_reason = NULL, waiting_until = NULL, " +
      "session_id = NULL, expires_at = NULL, lease_owner = NULL, lease_until = NULL WHERE workspace_id = ? " +
      "AND local_id = ? AND status = 'pending' AND lease_owner = 'worker'"

  const val SKIPPED_LARGE =
    "UPDATE backup_assets SET status = 'skipped_large', size = ?, last_error = ?, error_code = NULL, " +
      "waiting_reason = NULL, waiting_until = NULL, session_id = NULL, lease_owner = NULL, lease_until = " +
      "NULL WHERE workspace_id = ? AND local_id = ? AND status = 'pending' AND lease_owner = 'worker'"

  const val WAIT =
    "UPDATE backup_assets SET waiting_reason = ?, waiting_until = ?, error_code = ?, last_error = ?, " +
      "wait_count = wait_count + 1, first_wait_at = COALESCE(first_wait_at, ?), session_id = ?, lease_owner " +
      "= NULL, lease_until = NULL WHERE workspace_id = ? AND local_id = ? AND status = 'pending' AND " +
      "lease_owner = 'worker'"

  const val WAIT_LIMIT =
    "UPDATE backup_assets SET status = 'error', last_error = ?, waiting_reason = NULL, waiting_until = " +
      "NULL, lease_owner = NULL, lease_until = NULL WHERE workspace_id = ? AND local_id = ? AND status = " +
      "'pending' AND wait_count > 50 AND first_wait_at <= ?"

  const val CHARGE =
    "UPDATE backup_assets SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= 5 THEN 'error' " +
      "ELSE 'pending' END, last_error = ?, error_code = ?, waiting_reason = NULL, waiting_until = NULL, " +
      "session_id = NULL, expires_at = NULL, lease_owner = NULL, lease_until = NULL WHERE workspace_id = ? " +
      "AND local_id = ? AND status = 'pending' AND lease_owner = 'worker'"

  const val FOLDER_GET =
    "SELECT folder_id FROM backup_folder_cache WHERE workspace_id = ? AND path = ? AND checked_at > " +
      "CAST(? AS INTEGER)"

  const val FOLDER_PUT =
    "INSERT OR REPLACE INTO backup_folder_cache (workspace_id, path, folder_id, checked_at) VALUES (?, ?, " +
      "?, ?)"

  const val FOLDER_DELETE =
    "DELETE FROM backup_folder_cache WHERE workspace_id = ? AND path = ?"

  const val RECORD_RUN =
    "INSERT INTO backup_runs (id, workspace_name, uploaded, deduped, skipped_large, failed, at, platform, " +
      "window_kind, window_ms, settled, planned, queued, staging_ms, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, " +
      "'android', 'worker-native', ?, ?, ?, ?, NULL, ?)"

  /** By their names in the file. */
  val all: Map<String, String> = mapOf(
    "assetColumns" to ASSET_COLUMNS,
    "tables" to TABLES,
    "stateGet" to STATE_GET,
    "stateSet" to STATE_SET,
    "stateDelete" to STATE_DELETE,
    "newestCreatedAt" to NEWEST_CREATED_AT,
    "failed" to FAILED,
    "reopen" to REOPEN,
    "discover" to DISCOVER,
    "pick" to PICK,
    "countForJs" to COUNT_FOR_JS,
    "countPlannable" to COUNT_PLANNABLE,
    "lease" to LEASE,
    "release" to RELEASE,
    "releaseAll" to RELEASE_ALL,
    "setSize" to SET_SIZE,
    "pairChecked" to PAIR_CHECKED,
    "setSession" to SET_SESSION,
    "clearSession" to CLEAR_SESSION,
    "uploaded" to UPLOADED,
    "skippedLarge" to SKIPPED_LARGE,
    "wait" to WAIT,
    "waitLimit" to WAIT_LIMIT,
    "charge" to CHARGE,
    "folderGet" to FOLDER_GET,
    "folderPut" to FOLDER_PUT,
    "folderDelete" to FOLDER_DELETE,
    "recordRun" to RECORD_RUN,
  )
}
