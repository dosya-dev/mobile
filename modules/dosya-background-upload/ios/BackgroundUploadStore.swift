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

/// The staging directory and the job file, guarded by one serial queue.
/// Application Support rather than Caches: iOS purges Caches under pressure,
/// which would fail queued tasks mid-night.
final class BackgroundUploadStore {
  static let shared = BackgroundUploadStore()
  let queue = DispatchQueue(label: "dev.dosya.background-upload.store")
  let directory: URL
  private let jobsFile: URL
  private var jobs: [String: PersistedJob] = [:]

  private init() {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    directory = base.appendingPathComponent("backup-staging", isDirectory: true)
    jobsFile = directory.appendingPathComponent("jobs.json")
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues(); values.isExcludedFromBackup = true
    var dir = directory; try? dir.setResourceValues(values)
    if let data = try? Data(contentsOf: jobsFile), let decoded = try? JSONDecoder().decode([String: PersistedJob].self, from: data) {
      jobs = decoded
    }
  }

  /// `flush: false` keeps the change in memory only. Progress callbacks arrive
  /// hundreds of times a second and every flush is a full JSON re-encode plus
  /// an atomic rewrite, so byte counters are updated in memory and flushed on
  /// a state transition or when the progress throttle fires.
  func withJobs<T>(flush: Bool = true, _ body: (inout [String: PersistedJob]) -> T) -> T {
    queue.sync {
      let out = body(&jobs)
      if flush { write() }
      return out
    }
  }

  /// Writes what is in memory; pairs with `withJobs(flush: false)`.
  func flush() { queue.sync { write() } }

  /// Callers hold `queue`.
  private func write() {
    if let data = try? JSONEncoder().encode(jobs) { try? data.write(to: jobsFile, options: .atomic) }
  }

  func readJobs() -> [String: PersistedJob] { queue.sync { jobs } }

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
      for url in items where url.lastPathComponent != "jobs.json" && url.pathExtension != "part" {
        files += 1
        let size = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        if BackgroundUploadStore.holdsVideoSlot(size: size, ext: url.pathExtension) { bigFiles += 1; bigBytes += size } else { bytes += size }
      }
    }
    return (bytes, files, bigFiles, bigBytes)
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
      let keep = Set(keepPaths)
      let referenced = Set(jobs.values.map { $0.path })
      guard let items = try? FileManager.default.contentsOfDirectory(
        at: directory, includingPropertiesForKeys: [.contentModificationDateKey]
      ) else { return }
      for url in items where url.lastPathComponent != "jobs.json" {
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
