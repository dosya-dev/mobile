import Foundation

/// One persisted job. Written before the URLSession task is resumed and
/// updated from the session delegate, so a relaunch can attribute callbacks
/// and JS can drain results that arrived while it was not running.
struct PersistedJob: Codable {
  var jobId: String
  var taskId: Int
  var path: String
  var state: String        // queued | running | done | failed
  var bytesSent: Int64
  var bytesTotal: Int64
  var httpStatus: Int?
  var etag: String?
  var error: String?
  var acknowledged: Bool
}

/// How one task ended, as the session delegate saw it.
struct TaskOutcome {
  /// Nil when the task came back without its description and the rows that
  /// could name it were not readable yet.
  var jobId: String?
  var taskId: Int
  var ok: Bool
  var httpStatus: Int?
  var etag: String?
  var error: String?
}

/// The staging directory and the job file, guarded by one serial queue.
/// Application Support rather than Caches: iOS purges Caches under pressure,
/// which would fail queued tasks mid-night.
///
/// The job file is under the container's default protection class, so after
/// a reboot it cannot be read until the person unlocks the phone once. A
/// relaunch for the upload session can arrive before that. An unreadable
/// file is therefore NOT an empty store: `loaded` stays false, what arrives
/// meanwhile is kept in memory only, nothing is written to disk, and the
/// file is read and merged the next time it can be (every access retries,
/// and the session asks again when protected data becomes available).
final class BackgroundUploadStore {
  static let shared = BackgroundUploadStore()
  let queue = DispatchQueue(label: "dev.dosya.background-upload.store")
  let directory: URL
  private let jobsFile: URL
  /// A one-byte file under the same protection class as the job file, the
  /// ledger and the keychain tokens (complete until first user
  /// authentication). Readable exactly when those are. See `isUnlocked`.
  private let unlockProbe: URL
  private var jobs: [String: PersistedJob] = [:]
  /// True once the job file has been read (or found absent). While false the
  /// in-memory map holds only what this process has written since launch.
  private var loaded = false
  /// Tasks that ended while the job file could not be read. Their rows are on
  /// disk only, and iOS reports each end once: dropped here, the row would
  /// stay queued with no task behind it and be failed as lost, for a file
  /// that is stored already. Applied as soon as the file is read.
  private var early: [TaskOutcome] = []

  private init() {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    directory = base.appendingPathComponent("backup-staging", isDirectory: true)
    jobsFile = directory.appendingPathComponent("jobs.json")
    unlockProbe = directory.appendingPathComponent(".unlock-probe")
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues(); values.isExcludedFromBackup = true
    var dir = directory; try? dir.setResourceValues(values)
    loadIfNeeded()
  }

  /// Reads the job file when it has not been read yet. Callers hold `queue`
  /// (or are the initialiser). Rows written to memory before the file could
  /// be read win over the rows on disk: they are newer.
  private func loadIfNeeded() {
    guard !loaded else { return }
    let data: Data
    do {
      data = try Data(contentsOf: jobsFile)
    } catch let error as NSError {
      if isMissingFile(error) {
        loaded = true
      } else {
        // Most likely the protection class refusing the read before first
        // unlock. Leave `loaded` false; try again on the next access.
        NSLog("[dosya-background-upload] job file not readable yet: \(error.domain) \(error.code)")
      }
      return
    }
    let fromDisk = (try? JSONDecoder().decode([String: PersistedJob].self, from: data)) ?? [:]
    jobs = fromDisk.merging(jobs) { _, inMemory in inMemory }
    loaded = true
    guard !early.isEmpty else { return }
    for outcome in early { apply(outcome) }
    early = []
    write()
  }

  /// Callers hold `queue`.
  private func apply(_ outcome: TaskOutcome) {
    let id: String
    if let named = outcome.jobId {
      id = named
    } else {
      let rows = jobs.values.filter { $0.taskId == outcome.taskId && ($0.state == "queued" || $0.state == "running") }
      guard rows.count == 1 else { return }
      id = rows[0].jobId
    }
    jobs[id]?.state = outcome.ok ? "done" : "failed"
    jobs[id]?.httpStatus = outcome.httpStatus
    jobs[id]?.etag = outcome.etag
    jobs[id]?.error = outcome.error
  }

  /// Records how a task ended, on disk at once or, before first unlock, as
  /// soon as the job file can be read.
  func finish(_ outcome: TaskOutcome) {
    queue.sync {
      loadIfNeeded()
      if loaded { apply(outcome); write() } else { early.append(outcome) }
    }
  }

  private func isMissingFile(_ error: NSError) -> Bool {
    if error.domain == NSCocoaErrorDomain && (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError) { return true }
    if error.domain == NSPOSIXErrorDomain && error.code == ENOENT { return true }
    return false
  }

  /// Reads the job file if an earlier attempt could not; called when the
  /// session learns that protected data became available, so rows that were
  /// unreadable at launch are known before anything acts on the store.
  func reloadIfNeeded() {
    queue.sync {
      let wasLoaded = loaded
      loadIfNeeded()
      // The merge of rows written meanwhile goes to disk at once.
      if loaded && !wasLoaded { write() }
    }
  }

  /// Whether the job file has been read. False only before first unlock.
  var isLoaded: Bool { queue.sync { loaded } }

  /// Whether the phone has been unlocked once since it booted, which is what
  /// decides if the job file, the ledger and the tokens can be read.
  ///
  /// Not `UIApplication.isProtectedDataAvailable`: that answers for the
  /// stricter class that closes every time the screen locks, and a relaunch
  /// at night always finds the phone locked. The probe file is written under
  /// the class the real files use; reading it fails before first unlock and
  /// succeeds for the rest of the boot. When the probe does not exist yet,
  /// managing to create it answers the same question.
  func isUnlocked() -> Bool {
    queue.sync {
      if FileManager.default.fileExists(atPath: unlockProbe.path) {
        return (try? Data(contentsOf: unlockProbe)) != nil
      }
      return (try? Data("1".utf8).write(to: unlockProbe, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
    }
  }

  /// `flush: false` keeps the change in memory only. Progress callbacks arrive
  /// hundreds of times a second and every flush is a full JSON re-encode plus
  /// an atomic rewrite, so byte counters are updated in memory and flushed on
  /// a state transition or when the progress throttle fires.
  func withJobs<T>(flush: Bool = true, _ body: (inout [String: PersistedJob]) -> T) -> T {
    queue.sync {
      loadIfNeeded()
      let out = body(&jobs)
      if flush { write() }
      return out
    }
  }

  /// Writes what is in memory; pairs with `withJobs(flush: false)`.
  func flush() { queue.sync { write() } }

  /// Callers hold `queue`. Nothing is written while the file has not been
  /// read: the in-memory map would replace every row of the tasks in flight.
  private func write() {
    guard loaded else { return }
    if let data = try? JSONEncoder().encode(jobs) { try? data.write(to: jobsFile, options: .atomic) }
  }

  func readJobs() -> [String: PersistedJob] { queue.sync { loadIfNeeded(); return jobs } }

  /// Bytes and file count under the staging directory, the job file excluded.
  /// A staged video above this is held in the video slot rather than the
  /// bytes budget. Matches the old multipart threshold.
  static let bigFileThreshold: Int64 = 50 * 1024 * 1024
  private static let videoExtensions: Set<String> = ["mov", "mp4", "m4v", "3gp", "avi", "mkv", "hevc"]

  /// Only big VIDEOS go in the video slot. A big photo (ProRAW, a panorama)
  /// stays in the bytes budget: the slot refuses only videos, so a big photo
  /// counted there would be limited by nothing at all.
  static func holdsVideoSlot(size: Int64, ext: String) -> Bool {
    size > bigFileThreshold && videoExtensions.contains(ext.lowercased())
  }

  /// What the staging directory holds. `bytes` counts small files only: a big
  /// video now waits in the directory for as long as iOS takes to upload it
  /// (hours on a slow uplink), and counted against the 500 MB budget it held
  /// back every photo behind it. Big videos are counted in `bigFiles` /
  /// `bigBytes` instead and limited separately (see AssetStager).
  func usage() -> (bytes: Int64, files: Int, bigFiles: Int, bigBytes: Int64) {
    var bytes: Int64 = 0; var files = 0; var bigFiles = 0; var bigBytes: Int64 = 0
    if let items = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey]) {
      // `.part` files are skipped: staging is serial and usage is read before
      // each export, so any `.part` seen here is from an export that was
      // killed. Counted, a multi-GB one would fill the video slot, and the
      // video it belongs to (refused "busy") would never be staged again to
      // replace it. `sweepStaging` removes them after 24 hours.
      for url in items where !BackgroundUploadStore.isHousekeeping(url) && url.pathExtension != "part" {
        files += 1
        let size = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        if BackgroundUploadStore.holdsVideoSlot(size: size, ext: url.pathExtension) { bigFiles += 1; bigBytes += size } else { bytes += size }
      }
    }
    return (bytes, files, bigFiles, bigBytes)
  }

  /// The store's own files in the staging directory: never counted against
  /// the budget, never swept.
  private static func isHousekeeping(_ url: URL) -> Bool {
    let name = url.lastPathComponent
    return name == "jobs.json" || name == ".unlock-probe"
  }

  func remove(paths: [String]) {
    for p in paths { try? FileManager.default.removeItem(atPath: p) }
  }

  /// Deletes staged files nothing owns any more.
  ///
  /// A staged copy is normally removed the moment its result is acknowledged,
  /// but every path that skips that handshake leaves the file behind: a batch
  /// killed mid-plan, a ledger purged on sign-out, a workspace dropped from
  /// the destinations. Those files hold the staging budget until the app is
  /// deleted, and nothing else can name them - JS only knows the paths its own
  /// rows recorded.
  ///
  /// `keepPaths` is what the caller still owns (the staged copies of its
  /// queued rows). A file referenced by a persisted job is kept too, whatever
  /// the caller said: that one has a task uploading from it right now.
  ///
  /// `.part` files are exports in progress and are never named by either set,
  /// so they go only once they are too old to be anything but abandoned.
  func sweepStaging(keepPaths: [String]) {
    let cutoff = Date().addingTimeInterval(-24 * 60 * 60)
    queue.sync {
      // The persisted jobs are what protects the files of the tasks in
      // flight; until they can be read, nothing here is known to be unowned.
      loadIfNeeded()
      guard loaded else { return }
      let keep = Set(keepPaths)
      let referenced = Set(jobs.values.map { $0.path })
      guard let items = try? FileManager.default.contentsOfDirectory(
        at: directory, includingPropertiesForKeys: [.contentModificationDateKey]
      ) else { return }
      for url in items where !BackgroundUploadStore.isHousekeeping(url) {
        if url.pathExtension == "part" {
          let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date.distantPast
          if modified < cutoff { try? FileManager.default.removeItem(at: url) }
          continue
        }
        if keep.contains(url.path) || referenced.contains(url.path) { continue }
        try? FileManager.default.removeItem(at: url)
      }
    }
  }
}
