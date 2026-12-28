import Foundation
import UIKit

/// A task that JS cancelled, identified by the pair rather than the job id
/// alone: the same id can be enqueued again straight away, and the new task
/// must not be swallowed by the old cancellation.
private struct CancelledTask: Hashable {
  let jobId: String
  let taskId: Int
}

/// The one background URLSession. Created on first touch, and touched from
/// the app-delegate subscriber BEFORE any JS runs, because iOS delivers
/// relaunch events to whichever object claims the identifier.
final class BackgroundUploadSession: NSObject, URLSessionDataDelegate {
  static let shared = BackgroundUploadSession()
  static let identifier = "dev.dosya.app.backup-upload"

  private(set) lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: BackgroundUploadSession.identifier)
    config.isDiscretionary = false
    config.sessionSendsLaunchEvents = true
    // Six days: a task iOS defers over a long weekend still completes, and
    // the phone gives up before the server's seven-day session does.
    config.timeoutIntervalForResource = 6 * 24 * 60 * 60
    config.httpMaximumConnectionsPerHost = 4
    // A ceiling, not the Wi-Fi-only setting. A session's configuration is
    // frozen when the session is created, and the session is created once at
    // module start (OnCreate touches it) or on relaunch, in both cases before
    // any enqueue call, so a session-level flag could never follow the toggle.
    // The toggle is applied per request in `enqueue` instead: URLRequest has
    // its own `allowsCellularAccess`, captured when the task is created and
    // carried with the task across a relaunch. The alternative, rebuilding the
    // session whenever the setting changes, is the more fragile of the two: a
    // background session identifier cannot be reused until the previous
    // session has finished invalidating.
    config.allowsCellularAccess = true
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  /// The Wi-Fi-only setting as JS last passed it to `enqueue`; stamped onto
  /// every request created from that call onwards. Tasks already in flight keep
  /// the value they were created with.
  var allowsCellular = false
  /// The handler iOS passed with a background relaunch. Calling it tells iOS
  /// the app is done and may be suspended again, so it is held until JS has
  /// queued the next batch (see `finishRelaunchIfReady`), not called the
  /// moment the last delegate event arrives. Main queue only.
  var relaunchCompletion: (() -> Void)?
  /// The relaunch window: open from `beginRelaunchWindow` until
  /// `finishRelaunch`. Main queue only.
  private var relaunchWindowOpen = false
  private var relaunchEventsDelivered = false
  private var relaunchReleasedByJS = false
  private var relaunchBackgroundTask: UIBackgroundTaskIdentifier = .invalid
  private var relaunchTimer: DispatchWorkItem?
  private var relaunchWindowOpenedAt: Date?
  /// A relaunch handler that arrived before first unlock (see
  /// `holdRelaunchUntilUnlocked`). Main queue only.
  private var lockedRelaunchCompletion: (() -> Void)?
  private var lockedRelaunchTimer: DispatchWorkItem?
  /// The reconcile `OnCreate` asked for while protected data was unavailable;
  /// runs once it becomes available.
  private var reconcilePending = false
  /// How long a relaunch before first unlock keeps its handler before giving
  /// it back anyway, so iOS does not stop relaunching us for the session.
  private static let lockedRelaunchHoldSeconds: TimeInterval = 20
  /// When the last delivery finished. A cold start can create the session
  /// (module OnCreate) before iOS calls the app delegate, so the delivery can
  /// land just BEFORE the window opens; this lets the window count it.
  private var lastEventsDeliveredAt: Date?
  /// iOS gives a relaunched app about 30 seconds. Past this the window closes
  /// whether or not JS has answered, so a JS side that never boots (signed
  /// out, a crash, an older bundle without `finishRelaunch`) cannot get the
  /// app killed for overrunning.
  private static let relaunchWindowSeconds: TimeInterval = 25
  /// Set by the app-delegate subscriber, which is the only file that may see
  /// ExpoModulesCore. Run after our own relaunch handler, to release handlers
  /// other subscribers are holding for this session identifier.
  var releaseForeignRelaunchHandlers: (() -> Void)?
  var onJobFinished: (([String: Any]) -> Void)?
  var onProgress: (([String: Any]) -> Void)?
  private var lastProgressEmit = Date.distantPast
  private let store = BackgroundUploadStore.shared
  /// Tasks JS asked to cancel. `didCompleteWithError` still fires for a
  /// cancelled task; the pair sits here so that arrival is swallowed rather
  /// than reported as a failure for a job JS has already dropped.
  private var cancelled = Set<CancelledTask>()
  /// The start of each task's response body, by task identifier.
  ///
  /// A failed PUT used to reach JS as "HTTP 403" and nothing else, so every
  /// storage-side refusal - an expired signature, a clock skew, a policy
  /// mismatch - looked identical on the failed-items screen and in a bug
  /// report. R2 says exactly which it is in the body; the first few hundred
  /// bytes of it carry the code and the message.
  private var responseBodies: [Int: Data] = [:]
  /// Enough for the code and message of an S3-style error document. The point
  /// is to name the failure, not to keep the document.
  private static let responseBodyLimit = 512
  private let lock = NSLock()

  private override init() {
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(protectedDataDidBecomeAvailable),
      name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil
    )
  }

  // MARK: Before first unlock

  /// Main queue (the notification is posted there). Fires on every unlock,
  /// the first one after a boot included; the work below is a no-op on the
  /// others.
  @objc private func protectedDataDidBecomeAvailable() {
    // The job file first, so everything below sees the rows it holds.
    store.reloadIfNeeded()
    if reconcilePending {
      reconcilePending = false
      reconcile()
    }
    releaseLockedRelaunch()
  }

  /// `reconcile`, now or once the job file can be read. Before first unlock
  /// the file is unreadable, so the store knows no rows and there would be
  /// nothing to fail; worse, the task listing itself may be incomplete then,
  /// and a job failed on its word would be re-sent while its task still runs.
  func reconcileWhenUnlocked() {
    DispatchQueue.main.async {
      if self.store.isUnlocked() {
        self.store.reloadIfNeeded()
        self.reconcile()
      } else {
        self.reconcilePending = true
      }
    }
  }

  /// A relaunch before first unlock: the job file cannot be read, JS cannot
  /// read its ledger or its tokens, and a window opened now would only burn
  /// the time iOS granted. The handler is kept and called when protected data
  /// becomes available (the first unlock posts that too) or after
  /// `lockedRelaunchHoldSeconds`, whichever comes first. Main queue only (the
  /// app delegate calls on it).
  func holdRelaunchUntilUnlocked(_ completion: @escaping () -> Void) {
    // A handler already held belongs to an earlier relaunch; hand it back
    // rather than lose it under the new one.
    let previous = lockedRelaunchCompletion
    lockedRelaunchCompletion = completion
    lockedRelaunchTimer?.cancel()
    let timer = DispatchWorkItem { [weak self] in self?.releaseLockedRelaunch() }
    lockedRelaunchTimer = timer
    DispatchQueue.main.asyncAfter(deadline: .now() + BackgroundUploadSession.lockedRelaunchHoldSeconds, execute: timer)
    previous?()
  }

  /// Idempotent; the timer and the notification can both arrive.
  private func releaseLockedRelaunch() {
    lockedRelaunchTimer?.cancel()
    lockedRelaunchTimer = nil
    guard let completion = lockedRelaunchCompletion else { return }
    lockedRelaunchCompletion = nil
    completion()
    releaseForeignRelaunchHandlers?()
  }

  // MARK: Job lifecycle

  /// Takes the raw entries JS sent so that a malformed one can be recorded
  /// against its job id instead of vanishing: JS is waiting for a result for
  /// every job it staged a file for, and a dropped entry would strand that
  /// staged file in the budget forever.
  func enqueue(_ entries: [[String: Any]]) {
    for entry in entries {
      guard let jobId = entry["jobId"] as? String, !jobId.isEmpty else {
        // No id to report against, so a log line is all there is.
        NSLog("[dosya-background-upload] dropped an enqueue entry with no jobId")
        continue
      }
      let path = (entry["path"] as? String) ?? ""
      guard !path.isEmpty else { recordInvalid(jobId: jobId, path: path, reason: "missing path"); continue }
      guard let urlString = entry["url"] as? String, let url = URL(string: urlString), url.scheme != nil else {
        recordInvalid(jobId: jobId, path: path, reason: "unusable url")
        continue
      }
      // Absent headers are a bug in the caller, not an empty header set: a PUT
      // with no authorization would fail at the edge anyway, and failing here
      // says why.
      guard let headers = entry["headers"] as? [String: String] else {
        recordInvalid(jobId: jobId, path: path, reason: "missing headers")
        continue
      }

      var request = URLRequest(url: url)
      request.httpMethod = "PUT"
      request.allowsCellularAccess = allowsCellular
      for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
      let size = (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? NSNumber)?.int64Value ?? 0
      let task = session.uploadTask(with: request, fromFile: URL(fileURLWithPath: path))
      task.taskDescription = jobId
      // The scheduler plans a background session's tasks around what they
      // say they will move. Without the hint it treats an upload of unknown
      // size as the largest it may be and defers it longest. The answer is
      // a few bytes or a short error document.
      if size > 0 { task.countOfBytesClientExpectsToSend = size }
      task.countOfBytesClientExpectsToReceive = 1024
      // Persisted BEFORE resume, or a callback could arrive for a job the
      // file does not know.
      store.withJobs { $0[jobId] = PersistedJob(jobId: jobId, taskId: task.taskIdentifier, path: path, state: "queued", bytesSent: 0, bytesTotal: max(0, size), httpStatus: nil, etag: nil, error: nil, acknowledged: false) }
      task.resume()
    }
  }

  /// A job that never became a task. Written as a terminal row so `drain`
  /// hands it to JS exactly like a real failure, then announced.
  private func recordInvalid(jobId: String, path: String, reason: String) {
    let message = "invalid job: \(reason)"
    store.withJobs { $0[jobId] = PersistedJob(jobId: jobId, taskId: -1, path: path, state: "failed", bytesSent: 0, bytesTotal: 0, httpStatus: nil, etag: nil, error: message, acknowledged: false) }
    onJobFinished?(["jobId": jobId, "ok": false, "error": message])
  }

  func pending() -> [[String: Any]] {
    store.readJobs().values.filter { !$0.acknowledged }.map { j in
      var d: [String: Any] = ["jobId": j.jobId, "state": j.state, "bytesSent": j.bytesSent, "bytesTotal": j.bytesTotal]
      if let s = j.httpStatus { d["httpStatus"] = s }
      if let e = j.etag { d["etag"] = e }
      if let e = j.error { d["error"] = e }
      return d
    }
  }

  /// Every done/failed job not yet handed to JS; drops them from the file in
  /// the same critical section that reads them, so two drains can never return
  /// the same result twice. Idempotent by construction.
  func drain() -> [[String: Any]] {
    store.withJobs { jobs in
      var out: [[String: Any]] = []
      for (id, j) in jobs where !j.acknowledged && (j.state == "done" || j.state == "failed") {
        var d: [String: Any] = ["jobId": j.jobId, "ok": j.state == "done"]
        if let s = j.httpStatus { d["httpStatus"] = s }
        if let e = j.etag { d["etag"] = e }
        if let e = j.error { d["error"] = e }
        out.append(d)
        jobs.removeValue(forKey: id)
      }
      return out
    }
  }

  /// The same rows `drain` returns, left in place. JS records them in its
  /// ledger first and then names them to `ack`; a process that dies between
  /// the two sees them again on the next read instead of losing the results.
  func drainKeep() -> [[String: Any]] {
    store.readJobs().values
      .filter { !$0.acknowledged && ($0.state == "done" || $0.state == "failed") }
      .map { j in
        var d: [String: Any] = ["jobId": j.jobId, "ok": j.state == "done"]
        if let s = j.httpStatus { d["httpStatus"] = s }
        if let e = j.etag { d["etag"] = e }
        if let e = j.error { d["error"] = e }
        return d
      }
  }

  /// JS has recorded these results; mark them acknowledged and drop them.
  /// Only a terminal row goes: the same id may have been enqueued again since
  /// JS read the result, and that row has a live task behind it.
  func ack(jobIds: [String]) {
    let ids = Set(jobIds)
    guard !ids.isEmpty else { return }
    store.withJobs { jobs in
      for id in ids {
        guard var j = jobs[id], j.state == "done" || j.state == "failed" else { continue }
        j.acknowledged = true
        jobs[id] = j
        jobs.removeValue(forKey: id)
      }
    }
  }

  /// Takes the identity of each doomed job and drops its row in one critical
  /// section, so an enqueue of the same id immediately afterwards gets a fresh
  /// row and a fresh task identifier that this cancellation cannot touch. Only
  /// the tasks those captured identities name are cancelled, and only the
  /// captured pairs are suppressed in `didCompleteWithError`.
  func cancel(jobIds: [String]) {
    let ids = Set(jobIds)
    guard !ids.isEmpty else { return }
    let doomed: [CancelledTask] = store.withJobs { jobs in
      var out: [CancelledTask] = []
      for id in ids {
        guard let j = jobs.removeValue(forKey: id) else { continue }
        out.append(CancelledTask(jobId: id, taskId: j.taskId))
      }
      return out
    }
    guard !doomed.isEmpty else { return }
    lock.lock(); cancelled.formUnion(doomed); lock.unlock()
    session.getAllTasks { tasks in
      var matched = Set<CancelledTask>()
      for t in tasks {
        // Task identifiers restart at 1 with every new session object, so a row
        // persisted by an earlier launch can carry the identifier of an
        // unrelated live task. The description is the tie-breaker; where the
        // task has none and more than one doomed row claims the identifier,
        // cancelling either one could hit the wrong upload, so cancel neither.
        let candidates = doomed.filter { $0.taskId == t.taskIdentifier }
        guard !candidates.isEmpty else { continue }
        let pair: CancelledTask?
        if let description = t.taskDescription, !description.isEmpty {
          pair = candidates.first { $0.jobId == description }
        } else {
          pair = candidates.count == 1 ? candidates[0] : nil
        }
        guard let target = pair else { continue }
        matched.insert(target)
        t.cancel()
      }
      // Pairs with no live task get no completion callback to clear them.
      let unmatched = doomed.filter { !matched.contains($0) }
      if !unmatched.isEmpty {
        self.lock.lock(); self.cancelled.subtract(unmatched); self.lock.unlock()
      }
    }
  }

  /// A reboot, a force quit or a crash kills tasks without ever delivering a
  /// completion, leaving rows stuck at queued/running: `drain` would never
  /// return them, JS would never delete their staged copies, and the staging
  /// budget would fill with files nothing is uploading. Fails every stored job
  /// whose task the session no longer has.
  ///
  /// The candidate set is snapshotted before the (asynchronous) task listing,
  /// and each row is re-checked against that snapshot's taskId, so a job
  /// enqueued while the listing is in flight is never mistaken for a dead one.
  func reconcile() {
    let snapshot = store.readJobs()
    let candidates = snapshot.values.filter { $0.state == "queued" || $0.state == "running" }
    guard !candidates.isEmpty else { return }
    session.getAllTasks { tasks in
      let live = Set(tasks.map { $0.taskIdentifier })
      var finished: [[String: Any]] = []
      self.store.withJobs { jobs in
        for candidate in candidates where !live.contains(candidate.taskId) {
          guard var j = jobs[candidate.jobId], j.taskId == candidate.taskId else { continue }
          guard j.state == "queued" || j.state == "running" else { continue }
          j.state = "failed"
          j.error = "task missing after relaunch"
          jobs[candidate.jobId] = j
          finished.append(["jobId": j.jobId, "ok": false, "error": j.error ?? ""])
        }
      }
      for payload in finished { self.onJobFinished?(payload) }
    }
  }

  // MARK: URLSessionTaskDelegate

  /// `taskDescription` is set when the task is created, but a relaunch into a
  /// fresh process is not obliged to bring it back, so fall back to the
  /// persisted taskId and re-stamp the description for the callbacks that
  /// follow.
  ///
  /// Identifiers restart at 1 with every new session object, so a terminal row
  /// left by an earlier launch and not yet drained can share one with a live
  /// task. An unfinished row is therefore preferred over a terminal one, and
  /// an ambiguous match returns nil rather than attributing a completion to the
  /// wrong job: dictionary order is no basis for that decision.
  private func jobId(for task: URLSessionTask) -> String? {
    if let id = task.taskDescription, !id.isEmpty { return id }
    let rows = store.readJobs().values.filter { $0.taskId == task.taskIdentifier }
    let unfinished = rows.filter { $0.state == "queued" || $0.state == "running" }
    let match: PersistedJob?
    if unfinished.count == 1 {
      match = unfinished[0]
    } else if unfinished.isEmpty && rows.count == 1 {
      match = rows[0]
    } else {
      match = nil
    }
    guard let job = match else {
      if !rows.isEmpty {
        NSLog("[dosya-background-upload] task identifier \(task.taskIdentifier) matches \(rows.count) jobs (\(unfinished.count) unfinished); not attributing")
      }
      return nil
    }
    task.taskDescription = job.jobId
    return job.jobId
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    guard let id = jobId(for: task) else { return }
    let now = Date()
    let due = now.timeIntervalSince(lastProgressEmit) >= 0.5
    // In memory on every callback; to disk only on the first transition to
    // running and when the throttle fires, because a flush is a full re-encode
    // of every job plus an atomic file rewrite.
    let transitioned: Bool = store.withJobs(flush: false) { jobs in
      guard var j = jobs[id] else { return false }
      let changed = j.state != "running"
      j.state = "running"
      j.bytesSent = max(0, totalBytesSent)
      // NSURLSessionTransferSizeUnknown is -1; the size captured at enqueue is
      // the better answer then.
      if totalBytesExpectedToSend > 0 { j.bytesTotal = totalBytesExpectedToSend }
      jobs[id] = j
      return changed
    }
    if transitioned || due { store.flush() }
    guard due else { return }
    lastProgressEmit = now
    let all = store.readJobs().values
    onProgress?(["bytesSent": all.reduce(Int64(0)) { $0 + $1.bytesSent }, "bytesTotal": all.reduce(Int64(0)) { $0 + $1.bytesTotal }])
  }

  /// Upload tasks deliver their response body here. Bounded and dropped at
  /// completion, so a chatty error document cannot grow in memory.
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.lock()
    defer { lock.unlock() }
    let sofar = responseBodies[dataTask.taskIdentifier] ?? Data()
    let room = BackgroundUploadSession.responseBodyLimit - sofar.count
    guard room > 0 else { return }
    responseBodies[dataTask.taskIdentifier] = sofar + data.prefix(room)
  }

  /// One line of a response body, or nil when there is nothing worth saying.
  private func bodyPrefix(_ data: Data?) -> String? {
    guard let data, let text = String(data: data, encoding: .utf8) else { return nil }
    let oneLine = text
      .replacingOccurrences(of: "\n", with: " ")
      .replacingOccurrences(of: "\r", with: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return oneLine.isEmpty ? nil : oneLine
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    // Taken before the guard: a task whose job cannot be named still has to
    // give its buffer back.
    lock.lock()
    let body = responseBodies.removeValue(forKey: task.taskIdentifier)
    lock.unlock()
    // Before first unlock a task without its description cannot be named yet;
    // its outcome is kept and matched to its row once the rows are readable.
    let named = jobId(for: task)
    guard named != nil || !store.isLoaded else { return }
    let id = named ?? ""
    lock.lock()
    let wasCancelled = cancelled.remove(CancelledTask(jobId: id, taskId: task.taskIdentifier)) != nil
    lock.unlock()
    if wasCancelled {
      // JS dropped this job and `cancel` already removed its row. Remove it
      // again only if the row still belongs to this task: the same id may have
      // been enqueued again since, and that row is live.
      store.withJobs { jobs in
        if jobs[id]?.taskId == task.taskIdentifier { jobs.removeValue(forKey: id) }
      }
      return
    }
    let http = task.response as? HTTPURLResponse
    let status = http?.statusCode
    let etag = http?.value(forHTTPHeaderField: "ETag")?.replacingOccurrences(of: "\"", with: "")
    let ok = error == nil && (status ?? 0) >= 200 && (status ?? 0) < 300
    // Storage says why in the body; without it every refusal reads as a bare
    // "HTTP 403" on the failed-items screen and in every bug report.
    let refusal = bodyPrefix(body).map { "HTTP \(status ?? 0): \($0)" } ?? "HTTP \(status ?? 0)"
    let message = error?.localizedDescription ?? (ok ? nil : refusal)
    // A completion after JS released the window means JS has new work (its
    // event follows): the release no longer stands, or the end of delivery
    // would close the window under that work.
    DispatchQueue.main.async {
      if self.relaunchWindowOpen { self.relaunchReleasedByJS = false }
    }
    // Written to disk BEFORE the event: JS may not be running.
    store.finish(TaskOutcome(jobId: named, taskId: task.taskIdentifier, ok: ok, httpStatus: status, etag: etag, error: message))
    guard named != nil else { return }
    var payload: [String: Any] = ["jobId": id, "ok": ok]
    if let s = status { payload["httpStatus"] = s }
    if let e = etag { payload["etag"] = e }
    if let m = message { payload["error"] = m }
    onJobFinished?(payload)
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    DispatchQueue.main.async {
      self.relaunchEventsDelivered = true
      self.lastEventsDeliveredAt = Date()
      // No window was opened for this delivery (events that arrived while the
      // app was already running): nothing to wait for.
      if !self.relaunchWindowOpen { self.finishRelaunch(); return }
      self.finishRelaunchIfReady()
    }
  }

  // MARK: Relaunch window

  /// Called by the app delegate when iOS relaunches the app for this session.
  ///
  /// The upload chain lives on these windows: the batch iOS just finished is
  /// only followed by another if JS gets to stage and enqueue it before the
  /// app is suspended. Calling the completion handler as soon as the delegate
  /// events were delivered suspended the app while JS was still restoring its
  /// session, so the next batch was only queued the next time the person
  /// opened the app (or iOS granted the rare processing slot). A 30 GB
  /// library took weeks. The window now stays open until JS says it is done,
  /// under a background-task assertion, capped at `relaunchWindowSeconds`.
  func beginRelaunchWindow() {
    DispatchQueue.main.async {
      if self.relaunchWindowOpen {
        // A second relaunch for the same session while one is open: its
        // handler now waits for its own delivery. The timer is not extended;
        // the cap stays inside the time iOS granted the first.
        self.relaunchEventsDelivered = false
        return
      }
      self.relaunchWindowOpen = true
      self.relaunchWindowOpenedAt = Date()
      // A delivery that finished moments before the window opened (see
      // `lastEventsDeliveredAt`) belongs to this relaunch.
      self.relaunchEventsDelivered = self.lastEventsDeliveredAt.map { Date().timeIntervalSince($0) < 5 } ?? false
      self.relaunchReleasedByJS = false
      self.relaunchBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "dosya-backup-relaunch") { [weak self] in
        self?.finishRelaunch()
      }
      let timer = DispatchWorkItem { [weak self] in self?.finishRelaunch() }
      self.relaunchTimer = timer
      DispatchQueue.main.asyncAfter(deadline: .now() + BackgroundUploadSession.relaunchWindowSeconds, execute: timer)
    }
  }

  /// Main queue only (the module runs it there).
  func relaunchWindowRemainingMs() -> Double {
    guard relaunchWindowOpen, let opened = relaunchWindowOpenedAt else { return -1 }
    let left = BackgroundUploadSession.relaunchWindowSeconds - Date().timeIntervalSince(opened)
    return max(0, left * 1000)
  }

  /// Epoch milliseconds at which the open relaunch window began, 0 when none
  /// is open. Gives a window an identity, so JS can tell a second event in
  /// the same window from the first event of the next. Main queue only.
  func relaunchWindowOpenedAtMs() -> Double {
    guard relaunchWindowOpen, let opened = relaunchWindowOpenedAt else { return 0 }
    return (opened.timeIntervalSince1970 * 1000).rounded()
  }

  /// JS has settled what finished and queued what it could. A no-op outside a
  /// relaunch window, so JS may call it after any run.
  func releaseRelaunchFromJS() {
    DispatchQueue.main.async {
      guard self.relaunchWindowOpen else { return }
      self.relaunchReleasedByJS = true
      self.finishRelaunchIfReady()
    }
  }

  /// Both halves are needed: the delivered events are what JS settles, and
  /// JS's release is what says the next batch is with iOS.
  private func finishRelaunchIfReady() {
    if relaunchEventsDelivered && relaunchReleasedByJS { finishRelaunch() }
  }

  /// Idempotent: the timer, the expiration handler, JS and the delegate can
  /// each arrive here, in any order.
  private func finishRelaunch() {
    relaunchTimer?.cancel()
    relaunchTimer = nil
    relaunchWindowOpen = false
    relaunchWindowOpenedAt = nil
    relaunchEventsDelivered = false
    relaunchReleasedByJS = false
    let completion = relaunchCompletion
    relaunchCompletion = nil
    completion?()
    releaseForeignRelaunchHandlers?()
    if relaunchBackgroundTask != .invalid {
      UIApplication.shared.endBackgroundTask(relaunchBackgroundTask)
      relaunchBackgroundTask = .invalid
    }
  }
}
