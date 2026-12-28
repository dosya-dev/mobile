import Foundation
import Network

/// Whether the phone is on a network that costs nothing extra right now.
///
/// This is all a Wi-Fi-only backup has before iOS 27: it keeps us from
/// queueing files while on mobile data. A file queued on Wi-Fi is sent when
/// the system decides, which can be after the phone has left it.
enum NetworkPath {
  static func isInexpensive(timeout: TimeInterval = 2) -> Bool {
    let monitor = NWPathMonitor()
    let answered = DispatchSemaphore(value: 0)
    let lock = NSLock()
    var inexpensive = false
    monitor.pathUpdateHandler = { path in
      lock.lock()
      inexpensive = path.status == .satisfied && !path.isExpensive
      lock.unlock()
      answered.signal()
    }
    monitor.start(queue: DispatchQueue(label: "dev.dosya.photos-upload.path"))
    defer { monitor.cancel() }
    // No answer in time reads as mobile data.
    guard answered.wait(timeout: .now() + timeout) == .success else { return false }
    lock.lock()
    defer { lock.unlock() }
    return inexpensive
  }
}
