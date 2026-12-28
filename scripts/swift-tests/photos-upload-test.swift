import Foundation
import SQLite3

var failures = 0
func check(_ ok: Bool, _ name: String) {
  if !ok { failures += 1; print("FAIL: \(name)") }
}

// MARK: Fixtures

let folder = FileManager.default.temporaryDirectory.appendingPathComponent("photos-upload-\(UUID().uuidString)")
try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
let start: Int64 = 1_800_000_000_000
var clock = start
let ws = "ws_1"

/// The tables as src/backup/ledger.ts creates them.
let schema = """
  CREATE TABLE backup_assets (
    workspace_id TEXT NOT NULL, local_id TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL,
    fingerprint TEXT, status TEXT NOT NULL DEFAULT 'pending', remote_file_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
    mp_session TEXT, pair_checked INTEGER NOT NULL DEFAULT 0, session_id TEXT, job_id TEXT, staged_path TEXT, error_code TEXT,
    waiting_reason TEXT, waiting_until INTEGER, expires_at INTEGER, needs_download INTEGER NOT NULL DEFAULT 0, content_type TEXT,
    wait_count INTEGER NOT NULL DEFAULT 0, first_wait_at INTEGER, classified_at INTEGER,
    lease_owner TEXT, lease_until INTEGER, ext_job_id TEXT, host_file_id TEXT, uploaded_at INTEGER,
    ext_job_seen_at INTEGER, host_excluded INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace_id, local_id));
  CREATE TABLE backup_ext_state (key TEXT PRIMARY KEY, value TEXT);
  PRAGMA journal_mode = WAL;
  """

/// The app's connection to the same file.
final class App {
  let path: String
  private var db: OpaquePointer?
  init(_ name: String, schema: String = schema) {
    path = folder.appendingPathComponent(name + ".db").path
    sqlite3_open(path, &db)
    exec(schema)
  }
  func exec(_ sql: String) {
    var message: UnsafeMutablePointer<CChar>?
    if sqlite3_exec(db, sql, nil, nil, &message) != SQLITE_OK { check(false, "sql: \(message.map { String(cString: $0) } ?? "?")") }
  }
  func add(_ id: String, _ columns: [String: String] = [:]) {
    var all = ["workspace_id": "'\(ws)'", "local_id": "'\(id)'", "filename": "'\(id).HEIC'", "size": "0", "created_at": "1700000000"]
    all.merge(columns) { $1 }
    let keys = all.keys.sorted()
    exec("INSERT INTO backup_assets (\(keys.joined(separator: ","))) VALUES (\(keys.map { all[$0]! }.joined(separator: ",")))")
  }
  func get(_ sql: String) -> String? {
    var s: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &s, nil) == SQLITE_OK else { check(false, "query: \(sql)"); return nil }
    defer { sqlite3_finalize(s) }
    guard sqlite3_step(s) == SQLITE_ROW, let t = sqlite3_column_text(s, 0) else { return nil }
    return String(cString: t)
  }
  func col(_ id: String, _ column: String) -> String? { get("SELECT \(column) FROM backup_assets WHERE workspace_id = '\(ws)' AND local_id = '\(id)'") }
  func state(_ key: String) -> String? { get("SELECT value FROM backup_ext_state WHERE key = '\(key)'") }
}

/// A photo library whose jobs the test finishes by hand.
final class Library: UploadLibrary {
  final class Job {
    let id: String
    var request: URLRequest
    let kind: UploadResourceKind
    var state = "running"
    var retried = false
    var headers: [String: String]?
    var error: NSError?
    init(_ id: String, _ request: URLRequest, _ kind: UploadResourceKind) { self.id = id; self.request = request; self.kind = kind }
    var row: String { request.value(forHTTPHeaderField: "X-Dosya-Ledger-Row") ?? "" }
  }
  var hasFullAccess = true
  var jobLimit = 200
  var listsRunning = false
  var jobs: [Job] = []
  var assets: [String: AssetSources] = [:]
  var refuses: Set<String> = []
  var broken = false
  var onSources: () -> Void = {}
  private var made = 0

  func photo(_ id: String, live: Bool = false, bytes: Int64? = nil) {
    assets[id] = AssetSources(
      original: UploadSource(kind: .photo, filename: "IMG_\(id).HEIC", uti: "public.heic", byteCount: bytes, handle: self),
      paired: live ? UploadSource(kind: .pairedVideo, filename: "IMG_\(id).MOV", uti: "com.apple.quicktime-movie", byteCount: nil, handle: self) : nil)
  }
  func job(_ row: String) -> Job? { jobs.first { $0.row == row } }
  func finish(_ row: String, ok: Bool, headers: [String: String]? = nil, error: NSError? = nil) {
    guard let j = job(row) else { check(false, "no job for \(row)"); return }
    j.state = ok ? "succeeded" : "failed"; j.headers = headers; j.error = error
  }
  private func out(_ list: [Job]) -> [UploadJob] {
    list.map { UploadJob(id: $0.id, request: $0.request, succeeded: $0.state == "succeeded", headers: $0.headers, error: $0.error, handle: $0) }
  }
  func finishedJobs() -> [UploadJob] { out(jobs.filter { $0.state != "running" }) }
  func retryableJobs() -> [UploadJob] { out(jobs.filter { $0.state == "failed" && !$0.retried }) }
  func runningJobs() -> [UploadJob]? { listsRunning ? out(jobs.filter { $0.state == "running" }) : nil }
  func sources(assetIds: [String]) -> [String: AssetSources] { onSources(); return assets.filter { assetIds.contains($0.key) } }
  func create(_ uploads: [(request: URLRequest, source: UploadSource)]) throws {
    if broken { throw UploadLibraryError.other }
    if jobs.count + uploads.count > jobLimit { throw UploadLibraryError.limitReached }
    if uploads.contains(where: { refuses.contains($0.request.value(forHTTPHeaderField: "X-Dosya-Ledger-Row") ?? "") }) { throw UploadLibraryError.resource }
    for u in uploads { made += 1; jobs.append(Job("job\(made)", u.request, u.source.kind)) }
  }
  func retry(_ job: UploadJob, with request: URLRequest) throws {
    let j = job.handle as! Job
    check(!j.retried, "retried twice")
    j.retried = true; j.state = "running"; j.request = request; j.headers = nil; j.error = nil
  }
  func acknowledge(_ done: [UploadJob]) throws {
    let ids = Set(done.map(\.id))
    jobs.removeAll { ids.contains($0.id) }
  }
}

func credentials(token: String = "tok", wifiOnly: Bool = false, folder: String? = nil, expires: Int64? = nil, writtenAt: Int64 = start - 1000, maxBytes: Int64 = 1000) -> UploadCredentials {
  UploadCredentials(token: token, workspaceId: ws, baseUrl: UploadCredentials.allowedBaseUrl, maxBytes: maxBytes, wifiOnly: wifiOnly, folderPath: folder, tokenExpiresAt: expires, writtenAt: writtenAt)
}

@discardableResult
func run(_ app: App, _ library: Library, _ c: UploadCredentials? = credentials(), wifi: Bool = true, terminating: @escaping () -> Bool = { false }) -> UploadRunResult {
  guard let ledger = try! UploadLedger.open(path: app.path) else { check(false, "ledger opens"); return .failure }
  defer { ledger.close() }
  return UploadRun(library: library, ledger: ledger, credentials: c, networkAllowed: { wifi }, isTerminating: terminating, now: { clock }).perform()
}
let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)

// MARK: Requests

do {
  let c = credentials(folder: "Mobile Backup/F\u{131}rat 100%/Camera Roll")
  var utc = Calendar(identifier: .gregorian); utc.timeZone = TimeZone(identifier: "UTC")!
  let still = LedgerKey(workspaceId: ws, localId: "AB/L0/001")
  let r = UploadRequest.make(credentials: c, key: still.pair, kind: .pairedVideo, filename: "IMG_1.MOV", contentType: "video/quicktime", createdAt: 1_700_000_000, calendar: utc)!
  func h(_ n: String) -> String? { r.value(forHTTPHeaderField: n) }
  check(r.httpMethod == "PUT" && r.url?.absoluteString == "https://api.dosya.dev/api/backup/host/upload", "address")
  check(h("Authorization") == "Bearer tok" && h("X-Dosya-Workspace") == ws, "token and workspace")
  check(h("X-Dosya-Local-Id") == "AB/L0/001" && h("X-Dosya-Ledger-Row") == "AB/L0/001#video", "pair: asset id and row")
  check(h("X-Dosya-Resource") == "paired_video" && h("X-Dosya-Name") == "IMG_1.MOV", "pair: kind and name")
  check(h("X-Dosya-Source-Created") == "1700000000000", "created in ms")
  check(h("X-Dosya-Folder-Path") == "UTF-8''Mobile%20Backup%2FF%C4%B1rat%20100%25%2FCamera%20Roll%2F2023%2F11", "folder encoded, with the month")
  check(UploadRequest.key(of: r) == still.pair, "key read back")
  check(h("X-Dosya-Max-Bytes") == "1000", "size limit")
  let undated = UploadRequest.make(credentials: credentials(), key: still, kind: .photo, filename: "a", contentType: "image/heic", createdAt: 0)!
  check(undated.value(forHTTPHeaderField: "X-Dosya-Source-Created") == nil && undated.value(forHTTPHeaderField: "X-Dosya-Folder-Path") == nil, "no date, no folder: no header")
  check(undated.allowsCellularAccess, "mobile data allowed")
  let wifi = UploadRequest.refreshed(undated, credentials(token: "new", wifiOnly: true))
  check(!wifi.allowsCellularAccess && !wifi.allowsExpensiveNetworkAccess && wifi.value(forHTTPHeaderField: "Authorization") == "Bearer new", "refreshed")
  check(UploadRequest.headerText("IMG 1 (2).HEIC") == "IMG 1 (2).HEIC", "plain name")
  check(UploadRequest.headerText("100%25.jpg") == "UTF-8''100%2525.jpg", "a literal percent is encoded")
  check(UploadRequest.headerText("a\r\nX: b") == "UTF-8''a%0D%0AX%3A%20b", "no header injection")
  check(UploadRequest.pairName("IMG_1.HEIC") == "IMG_1.MOV" && UploadRequest.pairName("a.b.jpg") == "a.b.MOV" && UploadRequest.pairName("IMG") == "IMG.MOV" && UploadRequest.pairName(".x") == ".x.MOV", "pair names")
  check(UploadRequest.contentType(uti: "public.heic", filename: "a.HEIC", kind: .photo) == "image/heic", "type from the uti")
  check(UploadRequest.contentType(uti: "?", filename: "a.JPG", kind: .photo) == "image/jpeg", "type from the name")
}

// MARK: Credentials, written by the app's side

do {
  let contents = HostCredentialsFile.Contents(token: "t", workspaceId: ws, baseUrl: "https://api.dosya.dev", maxBytes: 99_614_720, wifiOnly: true, folderPath: "Mobile Backup/x", tokenExpiresAt: 1_800_000_000_000)
  try! HostCredentialsFile.write(contents, container: folder)
  let read = UploadCredentials.load(container: folder)
  check(read?.token == "t" && read?.workspaceId == ws && read?.maxBytes == 99_614_720 && read?.wifiOnly == true, "read back")
  check(read?.folderPath == "Mobile Backup/x" && read?.tokenExpiresAt == 1_800_000_000_000 && (read?.writtenAt ?? 0) > 0, "optional fields read back")
  check(HostCredentialsFile.relativePath == UploadCredentials.relativePath, "same file")
  try! HostCredentialsFile.write(.init(token: "t2", workspaceId: ws, baseUrl: "https://api.dosya.dev", maxBytes: 1, wifiOnly: false, folderPath: nil, tokenExpiresAt: nil), container: folder)
  let second = UploadCredentials.load(container: folder)
  check(second?.token == "t2" && second?.folderPath == nil && second?.tokenExpiresAt == nil, "replaced")
  try! HostCredentialsFile.clear(container: folder)
  try! HostCredentialsFile.clear(container: folder)
  check(UploadCredentials.load(container: folder) == nil, "cleared, twice")
  func parse(_ s: String) -> UploadCredentials? { UploadCredentials.parse(Data(s.utf8), writtenAt: 0) }
  check(parse(#"{"token":"t","workspaceId":"w","baseUrl":"https://evil.example","maxBytes":1,"wifiOnly":true}"#) == nil, "another address is refused")
  check(parse(#"{"token":"t"}"#) == nil && parse("no") == nil, "unknown shapes are refused")
}

// MARK: Outcomes

do {
  func read(_ ok: Bool, _ h: [String: String]?, _ e: NSError? = nil) -> UploadOutcome { UploadOutcome.read(succeeded: ok, headers: h, error: e) }
  check(read(true, nil) == .uploaded(fileId: nil, fingerprint: nil), "success without an answer")
  check(read(true, ["x-dosya-file-id": "f", "x-dosya-fingerprint": "p"]) == .uploaded(fileId: "f", fingerprint: "p"), "success")
  check(read(false, ["x-dosya-file-id": "f"]) == .uploaded(fileId: "f", fingerprint: nil), "the server's word counts")
  check(read(false, ["x-dosya-code": "too_large"]) == .handBack, "413")
  check(read(false, ["x-dosya-code": "host_token"]) == .stop(reason: "host_token") && read(false, ["x-dosya-code": "host_disabled"]) == .stop(reason: "host_disabled"), "401 and 403")
  check(read(false, ["x-dosya-code": "writes_paused", "retry-after": "30"]) == .pause(reason: "writes_paused", forMs: 30_000), "pause as long as asked")
  check(read(false, ["x-dosya-code": "busy", "retry-after": "soon"]) == .transient(reason: "busy", holdMs: 60_000), "busy, for the default time")
  check(read(false, ["x-dosya-code": "server_error"]) == .transient(reason: "server_error", holdMs: 900_000), "a server error is not the file's")
  check(read(false, ["x-dosya-code": "quota"]) == .pause(reason: "storage_limit", forMs: 21_600_000), "storage full")
  check(read(false, nil, offline) == .network && read(false, nil) == .unknown && read(false, ["server": "x"]) == .unknown, "network, and not known")
}

// MARK: Runs

do { // not prepared by the app
  check(try! UploadLedger.open(path: folder.path + "/none.db") == nil, "no ledger")
  let old = App("old", schema: "CREATE TABLE backup_assets (workspace_id TEXT, local_id TEXT);")
  check(try! UploadLedger.open(path: old.path) == nil, "older ledger")
}

do { // plans what is free, and nothing else
  let app = App("plan"), lib = Library()
  app.add("a"); app.add("b", ["created_at": "1600000000"])
  app.add("queued", ["status": "'queued'"]); app.add("tried", ["attempts": "5"]); app.add("staged", ["staged_path": "'/x'"])
  app.add("app", ["lease_owner": "'app'", "lease_until": "\(clock + 1)"]); app.add("lapsed", ["lease_owner": "'app'", "lease_until": "\(clock)", "created_at": "1800000000"])
  app.add("large", ["host_excluded": "1"]); app.add("held", ["waiting_until": "\(clock + 1)"]); app.add("other", ["workspace_id": "'ws_2'"])
  for id in ["a", "b", "queued", "tried", "staged", "app", "lapsed", "large", "held", "other"] { lib.photo(id) }
  check(run(app, lib) == .processing, "queued work")
  check(lib.jobs.map(\.row) == ["b", "a", "lapsed"], "free rows, oldest first")
  check(app.col("a", "lease_owner") == "ext" && app.col("a", "lease_until") == String(clock + 86_400_000), "leased for a day")
  check(app.col("a", "status") == "pending" && app.col("a", "pair_checked") == "1", "pending, asked for a pair")
  check(app.state("last_run_at") == String(clock) && app.state("job_limit") == "200" && app.state("queued") == "3", "state")
  check(run(app, lib) == .completed && lib.jobs.count == 3, "nothing moved: completed, no double")

  lib.finish("a", ok: true, headers: ["x-dosya-file-id": "file_a", "x-dosya-fingerprint": "fp"])
  check(run(app, lib) == .processing, "settled one, two under way")
  check(app.col("a", "status") == "uploaded" && app.col("a", "remote_file_id") == "file_a" && app.col("a", "host_file_id") == "file_a", "uploaded")
  check(app.col("a", "fingerprint") == "fp" && app.col("a", "ext_job_id") != nil && app.col("a", "uploaded_at") == String(clock) && app.col("a", "lease_owner") == nil, "uploaded: the rest")
  lib.finish("b", ok: true); lib.finish("lapsed", ok: true)
  check(run(app, lib) == .completed && lib.jobs.isEmpty, "all done")
  check(app.col("b", "status") == "uploaded" && app.col("b", "remote_file_id") == nil, "no answer to read: no file id")
}

do { // Live Photos are two jobs under one asset
  let app = App("live"), lib = Library()
  app.add("p"); lib.photo("p", live: true)
  run(app, lib)
  check(lib.jobs.map(\.row) == ["p", "p#video"] && lib.jobs.map(\.kind) == [.photo, .pairedVideo], "both halves")
  check(lib.job("p#video")?.request.value(forHTTPHeaderField: "X-Dosya-Name") == "IMG_p.MOV", "motion half named after the still")
  check(app.col("p#video", "lease_owner") == "ext" && app.col("p#video", "created_at") == "1700000000" && app.col("p", "pair_checked") == "1", "its row")
  lib.finish("p", ok: true); run(app, lib)
  check(app.col("p", "status") == "uploaded" && app.col("p#video", "status") == "pending", "each settled by its own job")

  let tight = App("tight"), one = Library()
  one.jobLimit = 1; tight.add("p"); one.photo("p", live: true)
  run(tight, one)
  check(one.jobs.map(\.row) == ["p"] && tight.col("p#video", "status") == "pending" && tight.col("p#video", "lease_owner") == nil, "no place: the motion half waits")
  one.finish("p", ok: true); run(tight, one)
  check(one.jobs.map(\.row) == ["p#video"], "and goes next")

  let both = App("both"), lib2 = Library()
  both.add("p"); both.add("p#video"); lib2.photo("p", live: true)
  run(both, lib2)
  check(lib2.jobs.count == 2, "a pair row picked with its still is sent once")
}

do { // fills the queue in batches, then keeps it full
  let app = App("fill"), lib = Library()
  lib.jobLimit = 45
  for i in 0..<100 { let id = String(format: "%03d", i); app.add(id, ["created_at": "\(1_700_000_000 + i)"]); lib.photo(id) }
  check(run(app, lib) == .processing && lib.jobs.count == 45 && app.state("queued") == "45", "full")
  for i in 0..<10 { lib.finish(String(format: "%03d", i), ok: true) }
  run(app, lib)
  check(lib.jobs.count == 45 && lib.jobs.last?.row == "054", "topped up")
}

do { // jobs the ledger does not know take places too
  let app = App("limit"), lib = Library()
  lib.jobLimit = 5
  for i in 0..<3 { lib.jobs.append(Library.Job("x\(i)", URLRequest(url: URL(string: "https://api.dosya.dev/")!), .photo)) }
  for i in 0..<5 { app.add("\(i)"); lib.photo("\(i)") }
  check(run(app, lib) == .processing && lib.jobs.count == 5, "takes what fits")
  check(app.get("SELECT COUNT(*) FROM backup_assets WHERE lease_owner = 'ext'") == "2", "the rest is let go")
}

do { // failures
  let app = App("fail"), lib = Library()
  for id in ["net", "big", "odd", "srv"] { app.add(id); lib.photo(id) }
  run(app, lib)
  lib.finish("net", ok: false, error: offline)
  lib.finish("big", ok: false, headers: ["x-dosya-code": "too_large"])
  lib.finish("odd", ok: false)
  lib.finish("srv", ok: false, headers: ["x-dosya-code": "server_error"])
  check(run(app, lib, credentials(token: "tok2")) == .processing, "retried")
  check(Set(lib.jobs.map(\.row)) == ["net", "odd", "srv"] && lib.jobs.allSatisfy { $0.retried && $0.state == "running" }, "one retry each, none for a refusal")
  check(lib.job("net")?.request.value(forHTTPHeaderField: "Authorization") == "Bearer tok2", "with today's token")
  check(app.col("big", "error_code") == "too_large_for_host" && app.col("big", "lease_owner") == nil && app.col("big", "status") == "pending" && app.col("big", "attempts") == "0", "413: the app's, uncharged")
  clock += 1000
  lib.finish("net", ok: false, error: offline)
  lib.finish("odd", ok: false)
  lib.finish("srv", ok: false, headers: ["x-dosya-code": "server_error"])
  lib.hasFullAccess = false // so that nothing is planned again below
  check(run(app, lib) == .completed && lib.jobs.isEmpty, "a second failure ends the job")
  check(app.col("net", "waiting_reason") == "transport" && app.col("net", "wait_count") == "1" && app.col("net", "first_wait_at") == String(clock) && app.col("net", "attempts") == "0", "network: waits, uncharged")
  check(app.col("odd", "error_code") == "too_large_for_host", "cause unknown twice: the app's")
  check(app.col("srv", "waiting_until") == String(clock + 900_000), "server error twice: held")
}

do { // the server says no
  let app = App("stop"), lib = Library()
  for id in ["a", "b", "c"] { app.add(id); lib.photo(id) }
  run(app, lib)
  lib.finish("a", ok: false, headers: ["x-dosya-code": "host_disabled"])
  lib.finish("b", ok: true)
  check(run(app, lib) == .completed && lib.jobs.map(\.row) == ["c"], "plans nothing more")
  check(app.state("stopped_reason") == "host_disabled" && app.col("a", "lease_owner") == nil && app.col("c", "lease_owner") == nil, "all leases let go")
  check(app.col("b", "status") == "uploaded", "what was stored counts")
  clock += 10_000
  run(app, lib)
  check(lib.jobs.count == 1 && app.state("stopped_reason") != nil, "stays stopped")
  lib.finish("c", ok: false, headers: ["x-dosya-code": "host_token"])
  run(app, lib, credentials(token: "new", writtenAt: clock - 1))
  check(app.state("stopped_reason") == nil && app.col("a", "lease_owner") == "ext", "new credentials start it again, an old token's refusal does not stop it")
  let expired = App("expired"), lib2 = Library()
  expired.add("a"); lib2.photo("a")
  check(run(expired, lib2, credentials(expires: clock)) == .completed && lib2.jobs.isEmpty && expired.state("stopped_reason") == "host_token", "expired token")
}

do { // pauses hold every file, not one after the other
  let app = App("pause"), lib = Library()
  for id in ["a", "b"] { app.add(id); lib.photo(id) }
  run(app, lib)
  lib.finish("a", ok: false, headers: ["x-dosya-code": "writes_paused", "retry-after": "120"])
  run(app, lib)
  check(app.col("a", "waiting_reason") == "writes_paused" && app.col("a", "waiting_until") == String(clock + 120_000), "held as long as asked")
  app.add("c"); lib.photo("c")
  run(app, lib)
  check(lib.job("c") == nil, "no new file meanwhile")
  clock += 120_000
  run(app, lib)
  check(lib.job("a") != nil && lib.job("c") != nil && app.state("paused_until") == nil, "then on")
}

do { // iOS holds a job for longer than the lease
  for lists in [false, true] {
    let app = App("days\(lists)"), lib = Library()
    lib.listsRunning = lists; lib.jobLimit = 3
    for id in ["a", "b", "c", "d"] { app.add(id); lib.photo(id) }
    run(app, lib)
    for day in 1...6 {
      clock += 86_400_001
      check(run(app, lib) == .completed && lib.jobs.map(\.row) == ["a", "b", "c"], "day \(day), listed \(lists): one job per file, no place for another")
    }
    lib.finish("a", ok: true)
    run(app, lib)
    check(lib.jobs.map(\.row) == ["b", "c", "d"] && app.col("a", "status") == "uploaded" && app.col("a", "ext_job_seen_at") == nil, "a late end counts, and frees its place")
    // The jobs are gone without a word.
    lib.jobs = []
    clock += lists ? 86_400_001 : 7 * 86_400_000
    run(app, lib)
    check(lib.jobs.map(\.row) == ["b", "c", "d"], "handed over again once the jobs must be gone")
  }
}

do { // stopped, or switched off and on, with a job under way
  for lists in [false, true] {
    let app = App("again\(lists)"), lib = Library()
    lib.listsRunning = lists
    for id in ["a", "b"] { app.add(id); lib.photo(id) }
    run(app, lib)
    lib.finish("a", ok: false, headers: ["x-dosya-code": "host_token"])
    run(app, lib)
    check(app.col("b", "lease_owner") == nil, "stopped: the app may have the row")
    clock += 1000
    run(app, lib, credentials(token: "new", writtenAt: clock))
    check(lib.jobs.map(\.row) == ["b", "a"], "new credentials, listed \(lists): one job per file")
    // hostUpload.ts, turnOff: releaseLeases("ext").
    app.exec("UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL WHERE lease_owner = 'ext'")
    clock += 1000
    run(app, lib, credentials(token: "new", writtenAt: clock))
    check(lib.jobs.map(\.row) == ["b", "a"] && app.state("queued") == "2", "off and on, listed \(lists): one job per file")
    lib.finish("b", ok: false, headers: ["x-dosya-code": "too_large"])
    run(app, lib, credentials(token: "new", writtenAt: clock))
    check(app.col("b", "host_excluded") == "1" && lib.job("b") == nil, "a refusal counts without a lease")
  }
}

do { // the app took a row whose job goes on
  let app = App("taken"), lib = Library()
  app.add("a"); lib.photo("a"); lib.listsRunning = true
  run(app, lib)
  app.exec("UPDATE backup_assets SET lease_owner = 'app', lease_until = \(clock + 1000)")
  run(app, lib)
  check(app.col("a", "lease_owner") == "app", "its lease stands")
  lib.finish("a", ok: false, headers: ["x-dosya-code": "server_error"]); run(app, lib)
  lib.finish("a", ok: false, headers: ["x-dosya-code": "server_error"]); run(app, lib)
  check(app.col("a", "waiting_reason") == nil && app.col("a", "ext_job_seen_at") == nil && app.col("a", "lease_owner") == "app", "and our failure is not its hold")
}

do { // what keeps a file away outlasts the app's writes, and a known size is enough
  let app = App("excluded"), lib = Library()
  app.add("a"); app.add("big", ["size": "1001"]); app.add("fits", ["size": "1000"])
  for id in ["a", "big", "fits"] { lib.photo(id) }
  run(app, lib)
  check(lib.jobs.map(\.row).sorted() == ["a", "fits"], "over the limit by the app's own reading")
  lib.finish("a", ok: false, headers: ["x-dosya-code": "too_large"]); run(app, lib)
  app.exec("UPDATE backup_assets SET error_code = 'transport' WHERE local_id = 'a'")
  run(app, lib)
  check(lib.job("a") == nil, "not taken again")
}

do { // no more than we want, whatever iOS allows
  let app = App("cap"), lib = Library()
  for i in 0..<80 { app.add("\(i)"); lib.photo("\(i)") }
  run(app, lib)
  check(lib.jobs.count == UploadRun.maxJobs && app.state("job_limit") == "200", "capped")
}

do { // Wi-Fi only
  let app = App("wifi"), lib = Library()
  app.add("a"); lib.photo("a")
  check(run(app, lib, credentials(wifiOnly: true), wifi: false) == .completed && lib.jobs.isEmpty && app.col("a", "lease_owner") == nil, "nothing on mobile data")
  run(app, lib, credentials(wifiOnly: true), wifi: true)
  check(lib.jobs.count == 1, "on Wi-Fi")
  lib.finish("a", ok: false, error: offline)
  run(app, lib, credentials(wifiOnly: true), wifi: false)
  check(lib.job("a")?.retried == false && app.col("a", "lease_owner") == "ext", "the retry is kept for Wi-Fi")
  let mobile = App("mobile"), lib2 = Library()
  mobile.add("a"); lib2.photo("a")
  run(mobile, lib2, credentials(), wifi: false)
  check(lib2.jobs.count == 1, "mobile data allowed: not asked")
}

do { // files that cannot go
  let app = App("odd"), lib = Library()
  for id in ["gone", "large", "bad", "ok"] { app.add(id); lib.photo(id) }
  lib.assets["gone"] = nil; lib.photo("large", bytes: 1001); lib.refuses = ["bad"]
  run(app, lib)
  check(lib.jobs.map(\.row) == ["ok"], "the one that can")
  for id in ["gone", "large", "bad"] { check(app.col(id, "error_code") == "too_large_for_host" && app.col(id, "lease_owner") == nil, "\(id): the app's") }
  let limited = App("limited"), lib2 = Library()
  limited.add("a"); lib2.hasFullAccess = false
  check(run(limited, lib2) == .completed && limited.col("a", "error_code") == nil, "without full access nothing looks deleted")
  let broken = App("broken"), lib3 = Library()
  broken.add("a"); lib3.photo("a"); lib3.broken = true
  check(run(broken, lib3) == .failure && broken.col("a", "lease_owner") == nil && broken.col("a", "error_code") == nil, "library trouble costs the file nothing")
}

do { // told to stop
  let app = App("end"), lib = Library()
  app.add("a"); lib.photo("a")
  var ending = false
  lib.onSources = { ending = true }
  run(app, lib, terminating: { ending })
  check(lib.jobs.isEmpty && app.col("a", "lease_owner") == nil, "a row taken but not handed over is let go")
}

do { // without credentials (signed out): only settles
  let app = App("none"), lib = Library()
  app.add("a"); app.add("b"); lib.photo("a"); lib.photo("b")
  lib.jobLimit = 1; run(app, lib); lib.jobLimit = 200
  lib.finish("a", ok: true)
  check(run(app, lib, nil) == .completed && lib.jobs.isEmpty && app.col("a", "status") == "uploaded", "settles, plans nothing")
}

do { // running jobs keep their lease; the app's rows are never touched
  let app = App("renew"), lib = Library()
  app.add("a"); app.add("b"); lib.photo("a"); lib.photo("b"); lib.listsRunning = true
  run(app, lib)
  app.exec("UPDATE backup_assets SET status = 'queued', lease_owner = NULL, lease_until = NULL WHERE local_id = 'b'")
  clock += 3_600_000
  lib.finish("b", ok: true)
  run(app, lib)
  check(app.col("a", "lease_until") == String(clock + 86_400_000), "renewed")
  check(app.col("b", "status") == "queued" && app.col("b", "ext_job_id") == nil, "a row the app has queued is its own")
}

do { // the app is writing
  let app = App("busy"), lib = Library()
  app.add("a"); lib.photo("a")
  app.exec("BEGIN IMMEDIATE")
  let ledger = try! UploadLedger.open(path: app.path, busyTimeoutMs: 50)!
  let r = UploadRun(library: lib, ledger: ledger, credentials: credentials(), networkAllowed: { true }, now: { clock }).perform()
  ledger.close()
  app.exec("COMMIT")
  check(r == .failure && lib.jobs.isEmpty && app.col("a", "lease_owner") == nil, "locked: tries another time")
}

try? FileManager.default.removeItem(at: folder)
if failures > 0 { exit(1) }
print("photos-upload: ok")
