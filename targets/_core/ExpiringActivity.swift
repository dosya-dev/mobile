import Foundation

/// Asks iOS for a little more time when the extension moves to the background,
/// until `end()`. Used around uploads and around a held RefreshLock: iOS kills
/// a process suspended while it holds a lock on a file in a shared container
/// (0xdead10cc), and a refresh cut off mid-way loses the rotated token.
///
/// When iOS takes the time back, `onExpire` runs (the owner stops its work)
/// and the thread holding the activity is released.
final class ExpiringActivity {
  /// `ProcessInfo.performExpiringActivity`, injectable for tests.
  typealias Begin = (_ reason: String, _ block: @escaping @Sendable (_ expired: Bool) -> Void) -> Void

  static let system: Begin = { reason, block in
    #if os(iOS)
    ProcessInfo.processInfo.performExpiringActivity(withReason: reason, using: block)
    #endif
  }

  private let done = DispatchSemaphore(value: 0)

  init(reason: String, onExpire: (() -> Void)? = nil, begin: Begin = ExpiringActivity.system) {
    let done = self.done
    begin(reason) { expired in
      if expired {
        // Called a second time, concurrently: the system wants the time back.
        onExpire?()
        done.signal()
      } else {
        // Hold the activity until `end` (or expiry above).
        done.wait()
      }
    }
  }

  /// Safe to call after expiry: the extra signal is never waited on.
  func end() { done.signal() }
}
