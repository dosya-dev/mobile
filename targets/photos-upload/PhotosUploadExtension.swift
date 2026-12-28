import ExtensionFoundation
import Foundation
import Photos

/// What one invocation does, whichever protocol the system calls us through.
@available(iOS 26.1, *)
final class PhotosUploadWorker: @unchecked Sendable {
  private static let appGroup = "group.dev.dosya.app"

  private let lock = NSLock()
  private var terminating = false

  func terminate() {
    lock.lock()
    terminating = true
    lock.unlock()
  }

  private func isTerminating() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return terminating
  }

  func process() -> PHBackgroundResourceUploadProcessingResult {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroup) else { return .failure }
    do {
      // Without a ledger there is nothing to send, and nowhere to write down
      // what was sent.
      guard let ledger = try UploadLedger.open(path: container.appendingPathComponent(UploadLedger.relativePath).path) else { return .completed }
      defer { ledger.close() }
      let run = UploadRun(
        library: PhotoLibraryJobs(), ledger: ledger, credentials: UploadCredentials.load(container: container),
        networkAllowed: { NetworkPath.isInexpensive() }, isTerminating: { [weak self] in self?.isTerminating() ?? true })
      switch run.perform() {
      case .completed: return .completed
      case .processing: return .processing
      case .failure: return .failure
      }
    } catch {
      return .failure
    }
  }
}

// iOS 27 replaced the protocol with an async one and deprecated this. Which
// one is started is decided at launch below; an SDK without the new protocol
// builds an extension that uses this one everywhere.
#if compiler(<6.4)
  @main
#endif
@available(iOS 26.1, *)
final class PhotosUploadExtension: PHBackgroundResourceUploadExtension {
  private let worker = PhotosUploadWorker()

  required init() {}

  func process() -> PHBackgroundResourceUploadProcessingResult { worker.process() }

  /// `process` returns after the row it is on.
  func notifyTermination() { worker.terminate() }
}

#if compiler(>=6.4)
  @available(iOS 27.0, *)
  final class PhotosUploadJobExtension: PHBackgroundResourceUploadJobExtension {
    private let worker = PhotosUploadWorker()

    required init() {}

    func processJobs() async -> PHBackgroundResourceUploadProcessingResult { worker.process() }

    func willTerminate() async { worker.terminate() }
  }

  @main
  enum PhotosUploadMain {
    @MainActor static func main() throws {
      if #available(iOS 27.0, *) {
        try PhotosUploadJobExtension.main()
      } else {
        try PhotosUploadExtension.main()
      }
    }
  }
#endif
