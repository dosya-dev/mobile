import AVFoundation
import Foundation
import Photos

/// Tells which originals are on this device, asking the photo library with
/// network access off, so nothing is ever downloaded.
enum AssetClassifier {
  /// A local original answers in milliseconds. Past this the library is not
  /// answering, which says nothing about where the file is.
  private static let assetTimeout: TimeInterval = 5
  /// No request starts later than this into one call, so a slow library
  /// cannot use up a short background window.
  private static let batchBudget: TimeInterval = 15

  private final class Answer {
    var local: Bool?
  }

  /// One asset at a time: each photo's data is loaded into memory to answer.
  /// Blocks the calling queue, which must not be the main queue (PhotoKit
  /// answers there). An id left out of the result is unknown.
  static func classify(_ localIds: [String]) -> [(localId: String, local: Bool)] {
    // Checked, not requested: this runs in the background.
    let access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    guard access == .authorized || access == .limited else { return [] }
    let started = Date()
    var assets: [String: PHAsset] = [:]
    PHAsset.fetchAssets(withLocalIdentifiers: localIds, options: nil).enumerateObjects { asset, _, _ in
      assets[asset.localIdentifier] = asset
    }
    var out: [(localId: String, local: Bool)] = []
    for id in localIds {
      if Date().timeIntervalSince(started) > batchBudget { break }
      guard let asset = assets[id] else { continue }
      if let local = autoreleasepool(invoking: { isLocal(asset) }) { out.append((id, local)) }
    }
    return out
  }

  private static func isLocal(_ asset: PHAsset) -> Bool? {
    let answer = Answer()
    let semaphore = DispatchSemaphore(value: 0)
    let manager = PHImageManager.default()
    let request: PHImageRequestID
    // The original version in both cases, because that is what staging
    // exports: an edited photo can have its rendered copy here and its
    // original in iCloud.
    switch asset.mediaType {
    case .image:
      let options = PHImageRequestOptions()
      options.isNetworkAccessAllowed = false
      options.isSynchronous = false
      options.version = .original
      request = manager.requestImageDataAndOrientation(for: asset, options: options) { data, _, _, info in
        answer.local = locality(found: data != nil, info: info)
        semaphore.signal()
      }
    case .video:
      let options = PHVideoRequestOptions()
      options.isNetworkAccessAllowed = false
      options.version = .original
      options.deliveryMode = .highQualityFormat
      request = manager.requestAVAsset(forVideo: asset, options: options) { video, _, info in
        answer.local = locality(found: video != nil, info: info)
        semaphore.signal()
      }
    default:
      return nil
    }
    guard semaphore.wait(timeout: .now() + assetTimeout) == .success else {
      manager.cancelImageRequest(request)
      return nil
    }
    return answer.local
  }

  /// Nil when the request failed for a reason that is not about iCloud.
  private static func locality(found: Bool, info: [AnyHashable: Any]?) -> Bool? {
    if (info?[PHImageResultIsInCloudKey] as? NSNumber)?.boolValue == true { return false }
    if found { return true }
    // Not our own timeout, whose answer is never read.
    if (info?[PHImageCancelledKey] as? NSNumber)?.boolValue == true { return false }
    if let error = info?[PHImageErrorKey] as? NSError, isNetworkError(error) { return false }
    return nil
  }

  private static func isNetworkError(_ error: NSError) -> Bool {
    if error.domain == NSURLErrorDomain { return true }
    guard error.domain == PHPhotosErrorDomain else { return false }
    if error.code == PHPhotosError.Code.networkAccessRequired.rawValue { return true }
    if #available(iOS 16, *) { return error.code == PHPhotosError.Code.networkError.rawValue }
    return false
  }
}
