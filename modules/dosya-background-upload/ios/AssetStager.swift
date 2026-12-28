import Foundation
import Photos
import CommonCrypto
import UniformTypeIdentifiers

/// `elapsedMs` is how long this one export took; 0 when the file was already
/// in the staging directory from an earlier run.
struct StagedResult { let localId: String; let kind: String; let path: String; let size: Int64; let filename: String; let mime: String; let elapsedMs: Double }
struct StageFailure { let localId: String; let kind: String; let reason: String }

/// What the caller may pass to `stage`. Both fields absent means the batch
/// runs as it always has: no deadline, downloads allowed.
struct StageOptions {
  /// Epoch milliseconds. No export starts once now plus its expected
  /// duration is past this; the requests left over fail with `deadline`.
  var deadlineMs: Double?
  /// False makes a not-local resource fail fast with `network_required`
  /// instead of waiting for an iCloud download. Default true.
  var allowNetwork: Bool = true
}

enum AssetStager {
  static let maxBytes: Int64 = 500 * 1024 * 1024
  static let maxFiles = 200
  /// Videos waiting in the staging directory at once, and their combined size.
  /// Six so a relaunch cycle moves more than a pair of videos while one
  /// uploads. The byte cap is checked before an export, whose size is not
  /// known yet, so the slot can hold up to this plus one 4 GiB file (about
  /// 6 GiB) at worst; the out-of-space hold on the JS side is what makes that
  /// acceptable on a small phone.
  static let maxBigFiles = 6
  static let maxBigBytes: Int64 = 2 * 1024 * 1024 * 1024

  /// What an export is expected to take before the first one of this process
  /// has been measured. Photos are a local copy of a few MB; a video is tens
  /// to hundreds, and iCloud originals longer still.
  static let defaultExpectedPhotoMs: Double = 800
  static let defaultExpectedVideoMs: Double = 6000
  /// No one export counts for more than this. An export suspended half-way
  /// reports the hours it slept, and an average above what a window has left
  /// would refuse every export after it.
  static let maxSamplePhotoMs: Double = 3000
  static let maxSampleVideoMs: Double = 12000

  /// Running average of successful exports in this process, one per kind of
  /// file, so the deadline check learns the device's real speed. Guarded by
  /// `timingLock`; staging is serial but the completion blocks run on
  /// PhotoKit's queue.
  private static var photoTiming = (totalMs: 0.0, count: 0)
  private static var videoTiming = (totalMs: 0.0, count: 0)
  private static let timingLock = NSLock()

  static func expectedMs(video: Bool) -> Double {
    timingLock.lock(); defer { timingLock.unlock() }
    let t = video ? videoTiming : photoTiming
    guard t.count > 0 else { return video ? defaultExpectedVideoMs : defaultExpectedPhotoMs }
    return t.totalMs / Double(t.count)
  }

  private static func recordElapsed(_ elapsed: Double, video: Bool) {
    let ms = min(max(0, elapsed), video ? maxSampleVideoMs : maxSamplePhotoMs)
    timingLock.lock(); defer { timingLock.unlock() }
    if video { videoTiming.totalMs += ms; videoTiming.count += 1 } else { photoTiming.totalMs += ms; photoTiming.count += 1 }
  }

  /// Exports every request in turn and returns when the last one has
  /// settled. Serial on purpose: `writeData` is asynchronous, and issuing the
  /// whole batch at once would run every budget check against the usage seen
  /// before the first export landed. The caller runs this on its own queue.
  static func stage(_ requests: [(localId: String, kind: String)], options: StageOptions = StageOptions(), into store: BackgroundUploadStore) -> (staged: [StagedResult], failed: [StageFailure]) {
    var staged: [StagedResult] = []; var failed: [StageFailure] = []
    var usage = store.usage()
    let lock = NSLock()
    var seenPaths = Set<String>()

    for req in requests {
      guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [req.localId], options: nil).firstObject else {
        lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: "unreadable")); lock.unlock()
        continue
      }
      let isVideo = req.kind == "original" && asset.mediaType == .video
      let resources = PHAssetResource.assetResources(for: asset)
      let wanted: PHAssetResource? = req.kind == "pairedVideo"
        ? resources.first { $0.type == .pairedVideo || $0.type == .fullSizePairedVideo }
        : resources.first { $0.type == .photo || $0.type == .video || $0.type == .fullSizePhoto || $0.type == .fullSizeVideo }
      guard let resource = wanted else {
        lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: "unreadable")); lock.unlock()
        continue
      }
      let ext = (resource.originalFilename as NSString).pathExtension
      let name = sha1("\(req.localId)|\(req.kind)") + (ext.isEmpty ? "" : ".\(ext)")
      let dest = store.directory.appendingPathComponent(name)

      if !seenPaths.insert(dest.path).inserted {
        // Duplicate (localId, kind) within this request list; the first request's
        // outcome (staged or failed) already covers this destination path.
        continue
      }

      if let size = fileSize(dest), size > 0 {
        // Already staged by a run that was killed before it enqueued. Costs
        // nothing, so it is returned whatever the deadline says.
        lock.lock()
        staged.append(StagedResult(localId: req.localId, kind: req.kind, path: dest.path, size: size, filename: resource.originalFilename, mime: mime(for: resource, ext: ext), elapsedMs: 0))
        lock.unlock()
        continue
      }

      // Below the reuse above, not before it: a full directory may be full of
      // exactly such copies, and refusing them would keep it full.
      lock.lock()
      let overBudget = usage.files >= maxFiles || usage.bytes >= maxBytes
      lock.unlock()
      if overBudget {
        lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: "budget")); lock.unlock()
        continue
      }
      // The video slot is full: this video waits, the photos behind it do
      // not. "busy" rather than "budget", because a budget refusal stops the
      // whole batch. A Live Photo's motion half is a few MB and never waits.
      lock.lock()
      let bigSlotFull = usage.bigFiles >= maxBigFiles || usage.bigBytes >= maxBigBytes
      lock.unlock()
      if bigSlotFull && isVideo {
        lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: "busy")); lock.unlock()
        continue
      }

      // `writeData` cannot be cancelled once issued, so the deadline is a
      // do-not-start rule: an export that would run past it is not begun.
      // Checked per request rather than once for the batch, because a photo
      // can still fit where the video before it did not.
      if let deadline = options.deadlineMs {
        let nowMs = Date().timeIntervalSince1970 * 1000
        if nowMs + expectedMs(video: isVideo) > deadline {
          lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: "deadline")); lock.unlock()
          continue
        }
      }

      // Export to a .part sibling and only move it into place on full success, so a
      // kill mid-export never leaves a truncated file at the path future runs reuse.
      let part = dest.appendingPathExtension("part")
      try? FileManager.default.removeItem(at: part)
      try? FileManager.default.removeItem(at: dest)
      let requestOptions = PHAssetResourceRequestOptions()
      requestOptions.isNetworkAccessAllowed = options.allowNetwork
      let allowNetwork = options.allowNetwork
      let started = Date()

      // Block this thread on each request's completion before moving to the
      // next one, so the budget check above sees the updated usage.
      let semaphore = DispatchSemaphore(value: 0)
      PHAssetResourceManager.default().writeData(for: resource, toFile: part, options: requestOptions) { error in
        defer { semaphore.signal() }
        if let error = error as NSError? {
          try? FileManager.default.removeItem(at: part)
          let reason = failureReason(error, allowNetwork: allowNetwork)
          lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: reason)); lock.unlock()
          return
        }
        guard let size = fileSize(part), size > 0 else {
          try? FileManager.default.removeItem(at: part)
          lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: "empty")); lock.unlock()
          return
        }
        try? FileManager.default.removeItem(at: dest)
        do {
          try FileManager.default.moveItem(at: part, to: dest)
        } catch {
          try? FileManager.default.removeItem(at: part)
          let reason = isOutOfSpace(error as NSError) ? "nospace" : "unreadable"
          lock.lock(); failed.append(StageFailure(localId: req.localId, kind: req.kind, reason: reason)); lock.unlock()
          return
        }
        let elapsedMs = Date().timeIntervalSince(started) * 1000
        // Only local copies: the figure is for windows that take nothing
        // else, and a download says nothing about how long one takes.
        if !allowNetwork { recordElapsed(elapsedMs, video: isVideo) }
        lock.lock()
        if BackgroundUploadStore.holdsVideoSlot(size: size, ext: ext) { usage.bigFiles += 1; usage.bigBytes += size } else { usage.bytes += size }
        usage.files += 1
        staged.append(StagedResult(localId: req.localId, kind: req.kind, path: dest.path, size: size, filename: resource.originalFilename, mime: mime(for: resource, ext: ext), elapsedMs: elapsedMs))
        lock.unlock()
      }
      semaphore.wait()
    }
    lock.lock(); defer { lock.unlock() }
    return (staged, failed)
  }

  /// Why an export failed, in the words JS acts on.
  ///
  /// With downloads disallowed, PhotoKit refuses a resource that is not on
  /// the device with `networkAccessRequired`. Any other error under that
  /// setting is also reported as `network_required`: the resource was not
  /// touched, and the cost of being wrong is one more attempt in a run that
  /// allows downloads, which then names the real reason. Reported as
  /// `unreadable` instead, a genuinely cloud-only original would be charged
  /// an attempt it never had a chance at.
  private static func failureReason(_ error: NSError, allowNetwork: Bool) -> String {
    if isOutOfSpace(error) { return "nospace" }
    if error.domain == PHPhotosErrorDomain && error.code == PHPhotosError.Code.networkAccessRequired.rawValue { return "network_required" }
    if !allowNetwork { return "network_required" }
    return "unreadable"
  }

  private static func isOutOfSpace(_ error: NSError) -> Bool {
    if error.domain == NSPOSIXErrorDomain && error.code == ENOSPC { return true }
    if error.domain == NSCocoaErrorDomain && error.code == NSFileWriteOutOfSpaceError { return true }
    return false
  }

  private static func fileSize(_ url: URL) -> Int64? {
    (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value
  }

  private static func mime(for resource: PHAssetResource, ext: String) -> String {
    if let uti = UTType(resource.uniformTypeIdentifier), let m = uti.preferredMIMEType { return m }
    switch ext.lowercased() {
    case "heic": return "image/heic"; case "jpg", "jpeg": return "image/jpeg"; case "png": return "image/png"
    case "mov": return "video/quicktime"; case "mp4": return "video/mp4"; default: return "application/octet-stream"
    }
  }

  private static func sha1(_ s: String) -> String {
    let data = Array(s.utf8); var digest = [UInt8](repeating: 0, count: Int(CC_SHA1_DIGEST_LENGTH))
    CC_SHA1(data, CC_LONG(data.count), &digest)
    return digest.map { String(format: "%02x", $0) }.joined()
  }
}
