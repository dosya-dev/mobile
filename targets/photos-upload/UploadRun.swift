import Foundation

/// A job the system has finished with, or is still running.
struct UploadJob {
  /// The system's identifier for it.
  let id: String
  let request: URLRequest
  let succeeded: Bool
  /// Lower-case names. Nil before iOS 26.4, and when nothing answered.
  let headers: [String: String]?
  let error: NSError?
  /// The library's own object, handed back to it untouched.
  let handle: AnyObject
}

/// One file of an asset. Never its bytes.
struct UploadSource {
  let kind: UploadResourceKind
  let filename: String
  let uti: String
  /// Nil where the system does not say (before iOS 27).
  let byteCount: Int64?
  let handle: AnyObject
}

/// What the app would back up of one asset: see AssetStager.stage.
struct AssetSources {
  let original: UploadSource?
  let paired: UploadSource?
}

enum UploadLibraryError: Error {
  /// The system holds as many jobs as it allows.
  case limitReached
  /// The library refuses this one file.
  case resource
  case other
}

/// The photo library, as far as a run needs it (PhotoLibraryJobs.swift).
protocol UploadLibrary {
  /// False without access to the whole library: assets would look deleted.
  var hasFullAccess: Bool { get }
  var jobLimit: Int { get }
  /// Succeeded or failed, and not acknowledged.
  func finishedJobs() -> [UploadJob]
  /// Failed, and never retried. A job can be retried once.
  func retryableJobs() -> [UploadJob]
  /// Nil where the system does not list them (before iOS 26.5).
  func runningJobs() -> [UploadJob]?
  func sources(assetIds: [String]) -> [String: AssetSources]
  /// All or none.
  func create(_ uploads: [(request: URLRequest, source: UploadSource)]) throws
  func retry(_ job: UploadJob, with request: URLRequest) throws
  func acknowledge(_ jobs: [UploadJob]) throws
}

enum UploadRunResult { case failure, processing, completed }

/// One invocation: settle what finished, retry what failed once, then hand
/// over new files until the system's queue is full.
final class UploadRun {
  static let batch = 20
  /// The most jobs we ask iOS to hold, however many it allows: what it holds
  /// waits for its moment, while a backup the person starts leaves it out.
  /// To be raised once the daily reports show what iOS gets through.
  static let maxJobs = 50

  private let library: UploadLibrary
  private let ledger: UploadLedger
  private let credentials: UploadCredentials?
  private let networkAllowed: () -> Bool
  private let isTerminating: () -> Bool
  private let now: () -> Int64

  /// Something changed hands with the system.
  private var progressed = false
  private var limitReached = false
  private var stopped = false
  private var pausedUntil: Int64 = 0
  private var jobGoneMs = UploadLedger.unlistedJobGoneMs
  private lazy var mayUseNetwork: Bool = credentials?.wifiOnly == true ? networkAllowed() : true

  /// `networkAllowed` is asked once, and only for a Wi-Fi-only backup.
  init(
    library: UploadLibrary, ledger: UploadLedger, credentials: UploadCredentials?,
    networkAllowed: @escaping () -> Bool, isTerminating: @escaping () -> Bool = { false },
    now: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
  ) {
    self.library = library
    self.ledger = ledger
    self.credentials = credentials
    self.networkAllowed = networkAllowed
    self.isTerminating = isTerminating
    self.now = now
  }

  /// `processing` asks the system to come back once the jobs are done. Apple
  /// wants it only from a run that moved something, so a run that found
  /// nothing to do says `completed` even with jobs still under way.
  func perform() -> UploadRunResult {
    do {
      let allowed = library.jobLimit
      try ledger.setState(.lastRunAt, String(now()))
      try ledger.setState(.jobLimit, String(allowed))
      try readStop()
      try settle()
      if try mayPlan() { try plan(limit: min(allowed, Self.maxJobs)) }
      let held = try ledger.held(seenAfter: seenAfter, now: now())
      try ledger.setState(.queued, String(held))
      if limitReached { return .processing }
      return progressed && !stopped && (held > 0 || isTerminating()) ? .processing : .completed
    } catch {
      return .failure
    }
  }

  private var seenAfter: Int64 { now() - jobGoneMs }

  // MARK: Whether to go on

  private func readStop() throws {
    pausedUntil = try ledger.stateMs(.pausedUntil) ?? 0
    // A stop holds until the app writes the credentials again: a new token,
    // or the server's word that the workspace may.
    if let at = try ledger.stateMs(.stoppedAt), at >= credentials?.writtenAt ?? 0 { stopped = true }
    if let expires = credentials?.tokenExpiresAt, expires <= now(), !stopped { try stop(UploadOutcome.hostToken) }
  }

  private func stop(_ reason: String) throws {
    stopped = true
    try ledger.setState(.stoppedReason, reason)
    try ledger.setState(.stoppedAt, String(now()))
    try ledger.releaseAll()
  }

  private func mayPlan() throws -> Bool {
    guard credentials != nil, !stopped, !isTerminating(), library.hasFullAccess, pausedUntil <= now(), mayUseNetwork else { return false }
    try ledger.setState(.stoppedReason, nil)
    try ledger.setState(.stoppedAt, nil)
    try ledger.setState(.pausedUntil, nil)
    return true
  }

  // MARK: Jobs the system has finished with

  private func settle() throws {
    // In this order: a job that fails between the two calls is then missing
    // from the first list, not taken for one that failed twice.
    let finished = library.finishedJobs()
    let retryable = library.retryableJobs()
    let firstFailures = Set(retryable.map(\.id))

    var done: [UploadJob] = []
    for job in finished where !firstFailures.contains(job.id) {
      if isTerminating() { break }
      try record(job)
      done.append(job)
    }
    // First, because a retry may need one of the places this frees.
    try acknowledge(done)

    done = []
    for job in retryable {
      if isTerminating() { break }
      if try !retried(job) { done.append(job) }
    }
    try acknowledge(done)
    guard let running = library.runningJobs() else { return }
    for job in running {
      if let key = UploadRequest.key(of: job.request) { try goesOn(key) }
    }
    // From here on a job that is not on the list has ended.
    jobGoneMs = UploadLedger.listedJobGoneMs
  }

  private func goesOn(_ key: LedgerKey) throws {
    try ledger.markJob(key, now: now())
    // After a stop the row is the app's to take: the job ends in a refusal.
    if !stopped { try ledger.renew(key, now: now()) }
  }

  /// Only for jobs already written down: the system forgets them now.
  private func acknowledge(_ jobs: [UploadJob]) throws {
    for start in stride(from: 0, to: jobs.count, by: Self.batch) {
      try library.acknowledge(Array(jobs[start..<min(start + Self.batch, jobs.count)]))
      progressed = true
    }
  }

  private func outcome(_ job: UploadJob) -> UploadOutcome {
    let outcome = UploadOutcome.read(succeeded: job.succeeded, headers: job.headers, error: job.error)
    // The refusal of a token the app has replaced since says nothing about
    // the one we have.
    if case .stop(UploadOutcome.hostToken) = outcome, let credentials, !UploadRequest.carriesToken(of: credentials, job.request) { return .network }
    return outcome
  }

  /// The one retry the system allows. True when the job stays with it.
  private func retried(_ job: UploadJob) throws -> Bool {
    let outcome = outcome(job)
    switch outcome {
    case .transient, .unknown: break
    default:
      try record(job, outcome)
      return false
    }
    guard let credentials, !stopped, pausedUntil <= now(),
      UploadRequest.key(of: job.request)?.workspaceId == credentials.workspaceId
    else {
      try record(job, .network)
      return false
    }
    // It keeps its place until the phone is on Wi-Fi again.
    guard mayUseNetwork else { return true }
    do {
      try library.retry(job, with: UploadRequest.refreshed(job.request, credentials))
      progressed = true
      if let key = UploadRequest.key(of: job.request) { try goesOn(key) }
      return true
    } catch UploadLibraryError.limitReached {
      limitReached = true
      return true
    } catch let failure as UploadLedger.Failure {
      throw failure
    } catch {
      try record(job, .network)
      return false
    }
  }

  private func record(_ job: UploadJob) throws { try record(job, outcome(job)) }

  private func record(_ job: UploadJob, _ outcome: UploadOutcome) throws {
    guard let key = UploadRequest.key(of: job.request) else { return }
    switch outcome {
    case .uploaded(let fileId, let fingerprint):
      try ledger.markUploaded(key, fileId: fileId, fingerprint: fingerprint, jobId: job.id, now: now())
    case .stop(let reason):
      if stopped { try ledger.release(key) } else { try stop(reason) }
    case .pause(let reason, let forMs):
      let until = now() + forMs
      pausedUntil = max(pausedUntil, until)
      try ledger.setState(.pausedUntil, String(pausedUntil))
      try ledger.wait(key, reason: reason, until: until, now: now())
    case .transient(let reason, let holdMs):
      try ledger.wait(key, reason: reason, until: holdMs.map { now() + $0 }, now: now())
    case .handBack, .unknown:
      try ledger.handBack(key)
    }
    // Last: until the job is acknowledged a run that is cut off here writes
    // the same again.
    try ledger.jobEnded(key)
  }

  // MARK: New jobs

  private struct Planned {
    let key: LedgerKey
    let request: URLRequest
    let source: UploadSource
  }

  private func plan(limit: Int) throws {
    guard let credentials else { return }
    var room = limit - (try ledger.held(seenAfter: seenAfter, now: now()))
    while room > 0, !limitReached, !isTerminating() {
      let rows = try ledger.lease(workspaceId: credentials.workspaceId, limit: min(Self.batch, room), maxBytes: credentials.maxBytes, seenAfter: seenAfter, now: now())
      if rows.isEmpty { return }
      let planned = try autoreleasepool { try prepare(rows, credentials, room: room) }
      room -= try submit(planned)
    }
  }

  /// Turns leased rows into requests. Every row either comes back in the
  /// result or has been let go.
  private func prepare(_ rows: [UploadLedger.Row], _ credentials: UploadCredentials, room: Int) throws -> [Planned] {
    let sources = library.sources(assetIds: Array(Set(rows.map(\.key.assetId))))
    var out: [Planned] = []
    /// Places the rows still to come will need.
    var waiting = rows.count
    let leased = Set(rows.map(\.key))

    func add(_ key: LedgerKey, _ source: UploadSource?, name: String?, createdAt: Int64) throws {
      guard let source, let name, source.byteCount.map({ $0 <= credentials.maxBytes }) ?? true,
        let request = UploadRequest.make(
          credentials: credentials, key: key, kind: source.kind, filename: name,
          contentType: UploadRequest.contentType(uti: source.uti, filename: source.filename, kind: source.kind), createdAt: createdAt)
      else { return try ledger.handBack(key) }
      out.append(Planned(key: key, request: request, source: source))
    }

    for row in rows {
      waiting -= 1
      let asset = sources[row.key.assetId]
      let pairName = asset?.original.map { UploadRequest.pairName($0.filename) }
      if row.key.isPair {
        try add(row.key, asset?.paired, name: pairName, createdAt: row.createdAt)
        continue
      }
      try add(row.key, asset?.original, name: asset?.original?.filename, createdAt: row.createdAt)
      guard let asset, let pairName, asset.original?.kind.isPhoto == true else { continue }
      guard let paired = asset.paired else {
        try ledger.markPairChecked(row.key)
        continue
      }
      // Without a place left the motion half is only given its row, and is
      // picked like any other later.
      let take = !leased.contains(row.key.pair) && out.count + waiting < room
      if try ledger.addPair(of: row, filename: pairName, take: take, seenAfter: seenAfter, now: now()) {
        try add(row.key.pair, paired, name: pairName, createdAt: row.createdAt)
      }
    }
    return out
  }

  /// How many jobs the system took.
  private func submit(_ planned: [Planned]) throws -> Int {
    if planned.isEmpty { return 0 }
    if isTerminating() {
      for p in planned { try ledger.release(p.key) }
      return 0
    }
    // Before the jobs exist: a process that ends in between leaves a file that
    // waits, not one that is sent twice.
    for p in planned { try ledger.markJob(p.key, now: now()) }
    do {
      try library.create(planned.map { ($0.request, $0.source) })
      progressed = true
      return planned.count
    } catch {
      // One refusal undoes the whole batch: find out which.
      return try submitOneByOne(planned)
    }
  }

  private func submitOneByOne(_ planned: [Planned]) throws -> Int {
    var taken = 0
    for (i, p) in planned.enumerated() {
      do {
        if isTerminating() { throw UploadLibraryError.limitReached }
        try library.create([(p.request, p.source)])
        progressed = true
        taken += 1
      } catch UploadLibraryError.resource {
        try ledger.handBack(p.key)
      } catch {
        for rest in planned[i...] { try ledger.release(rest.key) }
        guard case UploadLibraryError.limitReached = error else { throw error }
        limitReached = true
        return taken
      }
    }
    return taken
  }
}
