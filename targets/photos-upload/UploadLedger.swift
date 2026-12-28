import Foundation
import SQLite3

/// The app's backup ledger, seen from the extension's process.
///
/// src/backup/ledger.ts owns the tables: nothing here creates or changes one.
/// Every statement is a transaction of its own and none is open across a
/// PhotoKit call, because iOS kills a process it suspends with a lock on a
/// file in the shared container.
final class UploadLedger {
  static let relativePath = "Library/backup/backup.db"
  /// `TOO_LARGE_FOR_HOST_CODE` in ledger.ts. The app takes such a row. What
  /// keeps the extension off it from then on is `host_excluded`: the code goes
  /// with the app's next write.
  static let tooLargeCode = "too_large_for_host"
  /// `MAX_BACKUP_ATTEMPTS` on the app's side.
  static let maxAttempts: Int64 = 5
  static let leaseMs: Int64 = 24 * 60 * 60 * 1000
  /// A job outlives its lease: iOS may hold it for days, and creating another
  /// for the same file sends it twice. `ext_job_seen_at` says when the system
  /// was last known to have one. The file is not handed over again until its
  /// job has ended, or has not been seen for this long. Short where the system
  /// lists what it holds, long where it does not (before iOS 26.5).
  static let listedJobGoneMs: Int64 = leaseMs
  static let unlistedJobGoneMs: Int64 = 7 * leaseMs

  struct Row: Equatable {
    let key: LedgerKey
    /// Epoch seconds, as the scanner stores it.
    let createdAt: Int64
  }

  /// The keys of `backup_ext_state`. The first four are read by the app
  /// (`EXT_STATE_KEYS`), the others are the extension's own.
  enum StateKey: String {
    case lastRunAt = "last_run_at"
    case jobLimit = "job_limit"
    case queued
    case stoppedReason = "stopped_reason"
    case stoppedAt = "stopped_at"
    case pausedUntil = "paused_until"
  }

  struct Failure: Error { let code: Int32 }

  private enum Value { case int(Int64), text(String), null }

  private var db: OpaquePointer?
  private var statements: [String: OpaquePointer] = [:]

  /// Nil while the app has not prepared the ledger: no file, or an older
  /// shape. Throws when it is there and cannot be read right now.
  static func open(path: String, busyTimeoutMs: Int32 = 5_000) throws -> UploadLedger? {
    guard FileManager.default.fileExists(atPath: path) else { return nil }
    let ledger = try UploadLedger(path: path, busyTimeoutMs: busyTimeoutMs)
    guard try ledger.isReady() else { return nil }
    return ledger
  }

  private init(path: String, busyTimeoutMs: Int32) throws {
    let code = sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil)
    guard code == SQLITE_OK else {
      sqlite3_close_v2(db)
      db = nil
      throw Failure(code: code)
    }
    sqlite3_busy_timeout(db, busyTimeoutMs)
  }

  deinit { close() }

  func close() {
    for statement in statements.values { sqlite3_finalize(statement) }
    statements.removeAll()
    sqlite3_close_v2(db)
    db = nil
  }

  private func isReady() throws -> Bool {
    let columns = try run("SELECT COUNT(*) FROM pragma_table_info('backup_assets') WHERE name IN ('lease_owner', 'lease_until', 'ext_job_id', 'host_file_id', 'uploaded_at', 'ext_job_seen_at', 'host_excluded')") { Self.int($0, 0) }
    let state = try run("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'backup_ext_state'") { Self.int($0, 0) }
    return columns.first == 7 && state.first == 1
  }

  // MARK: Taking rows

  /// Rows nobody works on, now ours until `leaseMs` from now. Picking and
  /// taking is one statement, so the app cannot take one in between. Left out
  /// are files the system may still hold a job for (last seen after
  /// `seenAfter`) and those known to be over `maxBytes`; a size of 0 is one
  /// nobody has read yet.
  func lease(workspaceId: String, limit: Int, maxBytes: Int64, seenAfter: Int64, now: Int64) throws -> [Row] {
    guard limit > 0 else { return [] }
    let rows = try run(
      """
      UPDATE backup_assets SET lease_owner = 'ext', lease_until = ?1
       WHERE rowid IN (
         SELECT rowid FROM backup_assets
          WHERE workspace_id = ?2 AND status = 'pending' AND attempts < ?5 AND staged_path IS NULL
            AND host_excluded = 0 AND size <= ?7 AND COALESCE(ext_job_seen_at, 0) <= ?6
            AND (waiting_until IS NULL OR waiting_until <= ?3)
            AND (lease_owner IS NULL OR COALESCE(lease_until, 0) <= ?3)
          ORDER BY attempts ASC, created_at ASC, local_id ASC LIMIT ?4)
      RETURNING local_id, created_at
      """,
      [.int(now + Self.leaseMs), .text(workspaceId), .int(now), .int(Int64(limit)), .int(Self.maxAttempts), .int(seenAfter), .int(maxBytes)]
    ) { Row(key: LedgerKey(workspaceId: workspaceId, localId: Self.text($0, 0) ?? ""), createdAt: Self.int($0, 1)) }
    // RETURNING does not keep the order of the pick.
    return rows.filter { !$0.key.localId.isEmpty }.sorted { ($0.createdAt, $0.key.localId) < ($1.createdAt, $1.key.localId) }
  }

  /// Gives the motion half of a Live Photo its row, as the app does when it
  /// stages one, and notes that this still was asked. With `take`, the row is
  /// leased as well; false when someone else has it or it is done.
  func addPair(of still: Row, filename: String, take: Bool, seenAfter: Int64, now: Int64) throws -> Bool {
    let pair = still.key.pair
    try run(
      "INSERT OR IGNORE INTO backup_assets (workspace_id, local_id, filename, size, created_at) VALUES (?1, ?2, ?3, 0, ?4)",
      [.text(pair.workspaceId), .text(pair.localId), .text(filename), .int(still.createdAt)])
    var taken = false
    if take {
      taken = try !run(
        """
        UPDATE backup_assets SET lease_owner = 'ext', lease_until = ?1
         WHERE workspace_id = ?2 AND local_id = ?3 AND status = 'pending' AND attempts < ?5 AND staged_path IS NULL
           AND host_excluded = 0 AND COALESCE(ext_job_seen_at, 0) <= ?6
           AND (waiting_until IS NULL OR waiting_until <= ?4)
           AND (lease_owner IS NULL OR COALESCE(lease_until, 0) <= ?4)
        RETURNING local_id
        """,
        [.int(now + Self.leaseMs), .text(pair.workspaceId), .text(pair.localId), .int(now), .int(Self.maxAttempts), .int(seenAfter)]
      ) { _ in true }.isEmpty
    }
    try markPairChecked(still.key)
    return taken
  }

  func markPairChecked(_ key: LedgerKey) throws {
    try run("UPDATE backup_assets SET pair_checked = 1 WHERE workspace_id = ?1 AND local_id = ?2", [.text(key.workspaceId), .text(key.localId)])
  }

  /// The system has a job for the row, or is about to be given one.
  func markJob(_ key: LedgerKey, now: Int64) throws {
    try run("UPDATE backup_assets SET ext_job_seen_at = ?1 WHERE workspace_id = ?2 AND local_id = ?3", [.int(now), .text(key.workspaceId), .text(key.localId)])
  }

  /// The system has no job for the row any more, whoever has the row by now.
  func jobEnded(_ key: LedgerKey) throws {
    try run("UPDATE backup_assets SET ext_job_seen_at = NULL WHERE workspace_id = ?1 AND local_id = ?2", [.text(key.workspaceId), .text(key.localId)])
  }

  /// For a row whose job goes on. One that lost its lease is taken back,
  /// unless the app has it.
  func renew(_ key: LedgerKey, now: Int64) throws {
    try run(
      "UPDATE backup_assets SET lease_owner = 'ext', lease_until = ?1 WHERE workspace_id = ?2 AND local_id = ?3 AND status = 'pending' AND (lease_owner IS NULL OR lease_owner = 'ext' OR COALESCE(lease_until, 0) <= ?4)",
      [.int(now + Self.leaseMs), .text(key.workspaceId), .text(key.localId), .int(now)])
  }

  /// How many of the system's places are ours: rows in hand, and rows of any
  /// status whose job may still be there.
  func held(seenAfter: Int64, now: Int64) throws -> Int {
    let n = try run("SELECT COUNT(*) FROM backup_assets WHERE (status = 'pending' AND lease_owner = 'ext' AND lease_until > ?1) OR ext_job_seen_at > ?2", [.int(now), .int(seenAfter)]) { Self.int($0, 0) }
    return Int(n.first ?? 0)
  }

  // MARK: Settling rows

  /// A `queued` row is left alone: the app took it after our lease ran out,
  /// and its own job settles it.
  func markUploaded(_ key: LedgerKey, fileId: String?, fingerprint: String?, jobId: String, now: Int64) throws {
    try run(
      """
      UPDATE backup_assets
         SET status = 'uploaded', remote_file_id = COALESCE(?1, remote_file_id), host_file_id = COALESCE(?1, host_file_id),
             fingerprint = COALESCE(?2, fingerprint), ext_job_id = ?3, uploaded_at = ?4,
             last_error = NULL, error_code = NULL, waiting_reason = NULL, waiting_until = NULL, lease_owner = NULL, lease_until = NULL
       WHERE workspace_id = ?5 AND local_id = ?6 AND status IN ('pending', 'error')
      """,
      [Self.optional(fileId), Self.optional(fingerprint), .text(jobId), .int(now), .text(key.workspaceId), .text(key.localId)])
  }

  /// To the app for good, which sends the file in parts or finds out what is
  /// wrong.
  func handBack(_ key: LedgerKey) throws {
    try run("UPDATE backup_assets SET host_excluded = 1, ext_job_seen_at = NULL WHERE workspace_id = ?1 AND local_id = ?2", [.text(key.workspaceId), .text(key.localId)])
    try run(
      """
      UPDATE backup_assets
         SET error_code = '\(Self.tooLargeCode)', waiting_reason = NULL, waiting_until = NULL, ext_job_id = NULL, lease_owner = NULL, lease_until = NULL
       WHERE workspace_id = ?1 AND local_id = ?2 AND status = 'pending' AND COALESCE(lease_owner, 'ext') = 'ext'
      """,
      [.text(key.workspaceId), .text(key.localId)])
  }

  /// Back to pending at no cost to the file, free for either side. Also for a
  /// row whose lease was let go meanwhile, but not for one the app has.
  func wait(_ key: LedgerKey, reason: String, until: Int64?, now: Int64) throws {
    try run(
      """
      UPDATE backup_assets
         SET waiting_reason = ?1, error_code = ?1, waiting_until = ?2, wait_count = wait_count + 1, first_wait_at = COALESCE(first_wait_at, ?3),
             ext_job_id = NULL, lease_owner = NULL, lease_until = NULL
       WHERE workspace_id = ?4 AND local_id = ?5 AND status = 'pending' AND COALESCE(lease_owner, 'ext') = 'ext'
      """,
      [.text(reason), until.map { .int($0) } ?? .null, .int(now), .text(key.workspaceId), .text(key.localId)])
  }

  /// Taken but never handed to the system: as if it had not been picked.
  func release(_ key: LedgerKey) throws {
    try run(
      "UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL, ext_job_seen_at = NULL WHERE workspace_id = ?1 AND local_id = ?2 AND status = 'pending' AND lease_owner = 'ext'",
      [.text(key.workspaceId), .text(key.localId)])
  }

  /// The rows only. Jobs the system holds go on, and `ext_job_seen_at` keeps
  /// saying so.
  func releaseAll() throws {
    try run("UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL, ext_job_id = NULL WHERE lease_owner = 'ext' AND status = 'pending'")
  }

  // MARK: State

  func state(_ key: StateKey) throws -> String? {
    try run("SELECT value FROM backup_ext_state WHERE key = ?1", [.text(key.rawValue)]) { Self.text($0, 0) }.first ?? nil
  }

  func stateMs(_ key: StateKey) throws -> Int64? { try state(key).flatMap { Int64($0) } }

  /// Nil removes the key.
  func setState(_ key: StateKey, _ value: String?) throws {
    guard let value else {
      try run("DELETE FROM backup_ext_state WHERE key = ?1", [.text(key.rawValue)])
      return
    }
    try run(
      "INSERT INTO backup_ext_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [.text(key.rawValue), .text(value)])
  }

  // MARK: SQLite

  private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

  private static func int(_ s: OpaquePointer, _ column: Int32) -> Int64 { sqlite3_column_int64(s, column) }
  private static func text(_ s: OpaquePointer, _ column: Int32) -> String? { sqlite3_column_text(s, column).map { String(cString: $0) } }
  private static func optional(_ s: String?) -> Value { s.map { .text($0) } ?? .null }

  private func run(_ sql: String, _ values: [Value] = []) throws { _ = try run(sql, values) { _ in () } }

  /// Runs to the end and resets, so that no read or write stays open.
  private func run<T>(_ sql: String, _ values: [Value] = [], row: (OpaquePointer) -> T) throws -> [T] {
    let statement = try prepared(sql)
    defer {
      sqlite3_reset(statement)
      sqlite3_clear_bindings(statement)
    }
    for (i, value) in values.enumerated() {
      let index = Int32(i + 1)
      let code: Int32
      switch value {
      case .int(let n): code = sqlite3_bind_int64(statement, index, n)
      case .text(let s): code = sqlite3_bind_text(statement, index, s, -1, Self.transient)
      case .null: code = sqlite3_bind_null(statement, index)
      }
      guard code == SQLITE_OK else { throw Failure(code: code) }
    }
    var out: [T] = []
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_ROW: out.append(row(statement))
      case SQLITE_DONE: return out
      case let code: throw Failure(code: code)
      }
    }
  }

  private func prepared(_ sql: String) throws -> OpaquePointer {
    if let statement = statements[sql] { return statement }
    var statement: OpaquePointer?
    let code = sqlite3_prepare_v2(db, sql, -1, &statement, nil)
    guard code == SQLITE_OK, let statement else { throw Failure(code: code) }
    statements[sql] = statement
    return statement
  }
}
