import Foundation
import Photos

/// One file to send. A photo in the library can be several: the picture, the
/// motion of a Live Photo, a RAW beside the JPEG, and the edited version.
struct PhotoItem {
  let resource: PHAssetResource
  let id: String
  let kind: String
  let rev: String
  /// The name the photo has on the phone. All its files are named after it.
  let name: String
  let takenAt: Double?
  let size: Int64

  var key: [String: Any] { ["id": id, "kind": kind, "rev": rev] }
  var meta: [String: Any] {
    var m = key
    m["name"] = name
    m["fileName"] = resource.originalFilename
    if let takenAt { m["takenAt"] = takenAt }
    return m
  }
}

enum PhotoItems {
  static func library() -> PHFetchResult<PHAsset> {
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    options.predicate = NSPredicate(
      format: "mediaType == %d OR mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
    return PHAsset.fetchAssets(with: options)
  }

  static func of(_ asset: PHAsset) -> [PhotoItem] {
    let resources = PHAssetResource.assetResources(for: asset)
    let name = resources.first { $0.type == .photo || $0.type == .video }?.originalFilename
      ?? resources.first?.originalFilename ?? "photo"
    let takenAt = asset.creationDate.map { ($0.timeIntervalSince1970 * 1000).rounded() }
    var seen = Set<String>()
    return resources.compactMap { resource in
      guard let kind = kind(resource.type), seen.insert(kind).inserted else { return nil }
      let size = byteSize(resource)
      // Originals never change. An edit does, and the asset's modification
      // date is no guide: marking a favourite moves it too. The size is.
      let rev = kind.hasPrefix("edited") ? String(size) : ""
      return PhotoItem(resource: resource, id: asset.localIdentifier, kind: kind, rev: rev, name: name, takenAt: takenAt, size: size)
    }
  }

  private static func kind(_ type: PHAssetResourceType) -> String? {
    switch type {
    case .photo, .video: return "original"
    case .alternatePhoto: return "alternate"
    case .pairedVideo: return "pairedVideo"
    case .fullSizePhoto, .fullSizeVideo: return "edited"
    case .fullSizePairedVideo: return "editedVideo"
    default: return nil
    }
  }

  /// Photos has the size but no public property for it. Asked for only when
  /// it is there; it feeds the progress bar and nothing breaks without it.
  private static func byteSize(_ resource: PHAssetResource) -> Int64 {
    guard resource.responds(to: NSSelectorFromString("fileSize")) else { return 0 }
    return (resource.value(forKey: "fileSize") as? NSNumber)?.int64Value ?? 0
  }

  /// Streams the file as it is in the library, fetching it from iCloud first
  /// when only a small version is on the phone. `take` may block.
  static func read(_ item: PhotoItem, allowICloud: Bool, take: @escaping (Data) throws -> Void) async throws {
    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = allowICloud
    let manager = PHAssetResourceManager.default()
    let state = ReadState()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
        let request = manager.requestData(for: item.resource, options: options) { data in
          guard state.error == nil else { return }
          do { try take(data) } catch {
            state.error = error
            if let request = state.request { manager.cancelDataRequest(request) }
          }
        } completionHandler: { error in
          if let stopped = state.error { continuation.resume(throwing: stopped) }
          else if error != nil { continuation.resume(throwing: TransferError.unreadable) }
          else { continuation.resume() }
        }
        state.request = request
      }
    } onCancel: {
      state.error = TransferError.cancelled
      if let request = state.request { manager.cancelDataRequest(request) }
    }
  }
}

private final class ReadState {
  private let lock = NSLock()
  private var _error: Error?
  private var _request: PHAssetResourceDataRequestID?
  var error: Error? {
    get { lock.lock(); defer { lock.unlock() }; return _error }
    set { lock.lock(); if _error == nil { _error = newValue }; lock.unlock() }
  }
  var request: PHAssetResourceDataRequestID? {
    get { lock.lock(); defer { lock.unlock() }; return _request }
    set { lock.lock(); _request = newValue; lock.unlock() }
  }
}
