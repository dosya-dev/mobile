import Foundation
import Photos

/// The photo library's upload jobs. Everything here is PhotoKit's word for
/// something UploadRun decides; the rules are over there.
///
/// Built against the iOS 26.1 calls. What later versions added is asked for
/// at run time, so that the project also builds with the SDK that lacks it.
@available(iOS 26.1, *)
final class PhotoLibraryJobs: UploadLibrary {
  var hasFullAccess: Bool { PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized }
  var jobLimit: Int { PHAssetResourceUploadJob.jobLimit }

  func finishedJobs() -> [UploadJob] { jobs(.acknowledge) }
  func retryableJobs() -> [UploadJob] { jobs(.retry) }

  func runningJobs() -> [UploadJob]? {
    // PHAssetResourceUploadJobActionProcess, iOS 26.5.
    guard #available(iOS 26.5, *), let process = PHAssetResourceUploadJob.Action(rawValue: 3) else { return nil }
    return jobs(process)
  }

  private func jobs(_ action: PHAssetResourceUploadJob.Action) -> [UploadJob] {
    let found = PHAssetResourceUploadJob.fetchJobs(action: action, options: nil)
    return (0..<found.count).map { i in
      let job = found.object(at: i)
      return UploadJob(
        id: job.localIdentifier, request: job.destination, succeeded: job.state == .succeeded,
        headers: answer(job, "responseHeaderFields") as? [String: String], error: answer(job, "error") as? NSError, handle: job)
    }
  }

  /// `responseHeaderFields` and `error`, public since iOS 26.4.
  private func answer(_ job: PHAssetResourceUploadJob, _ property: String) -> Any? {
    guard #available(iOS 26.4, *), job.responds(to: NSSelectorFromString(property)) else { return nil }
    return job.value(forKey: property)
  }

  /// The same files AssetStager.stage picks. Another choice would have
  /// another fingerprint, and the photo would be stored twice.
  func sources(assetIds: [String]) -> [String: AssetSources] {
    var out: [String: AssetSources] = [:]
    PHAsset.fetchAssets(withLocalIdentifiers: assetIds, options: nil).enumerateObjects { asset, _, _ in
      let resources = PHAssetResource.assetResources(for: asset)
      out[asset.localIdentifier] = AssetSources(
        original: resources.lazy.compactMap { Self.source($0, in: [.photo, .video, .fullSizePhoto, .fullSizeVideo]) }.first,
        paired: resources.lazy.compactMap { Self.source($0, in: [.pairedVideo, .fullSizePairedVideo]) }.first)
    }
    return out
  }

  private static func source(_ resource: PHAssetResource, in types: Set<PHAssetResourceType>) -> UploadSource? {
    guard types.contains(resource.type), let kind = kind(resource.type) else { return nil }
    return UploadSource(
      kind: kind, filename: resource.originalFilename, uti: resource.uniformTypeIdentifier, byteCount: byteCount(resource), handle: resource)
  }

  private static func kind(_ type: PHAssetResourceType) -> UploadResourceKind? {
    switch type {
    case .photo: return .photo
    case .video: return .video
    case .fullSizePhoto: return .fullSizePhoto
    case .fullSizeVideo: return .fullSizeVideo
    case .pairedVideo: return .pairedVideo
    case .fullSizePairedVideo: return .fullSizePairedVideo
    default: return nil
    }
  }

  private static func byteCount(_ resource: PHAssetResource) -> Int64? {
    #if compiler(>=6.4)
      if #available(iOS 27.0, *) { return resource.dataSize.map { Int64($0) } }
    #endif
    return nil
  }

  func create(_ uploads: [(request: URLRequest, source: UploadSource)]) throws {
    try change {
      for upload in uploads {
        guard let resource = upload.source.handle as? PHAssetResource else { continue }
        PHAssetResourceUploadJobChangeRequest.createJob(destination: upload.request, resource: resource)
      }
    }
  }

  func retry(_ job: UploadJob, with request: URLRequest) throws {
    var known = false
    try change {
      let change = Self.changeRequest(job)
      known = change != nil
      change?.retry(destination: request)
    }
    guard known else { throw UploadLibraryError.resource }
  }

  func acknowledge(_ jobs: [UploadJob]) throws {
    try change { for job in jobs { Self.changeRequest(job)?.acknowledge() } }
  }

  private static func changeRequest(_ job: UploadJob) -> PHAssetResourceUploadJobChangeRequest? {
    (job.handle as? PHAssetResourceUploadJob).flatMap { PHAssetResourceUploadJobChangeRequest(for: $0) }
  }

  private func change(_ block: @escaping () -> Void) throws {
    do {
      try PHPhotoLibrary.shared().performChangesAndWait(block)
    } catch let error as PHPhotosError {
      switch error.code {
      case .limitExceeded: throw UploadLibraryError.limitReached
      case .invalidResource, .missingResource, .requestNotSupportedForAsset: throw UploadLibraryError.resource
      default: throw UploadLibraryError.other
      }
    } catch {
      throw UploadLibraryError.other
    }
  }
}
