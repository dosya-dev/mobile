import Foundation

/// The decisions around refreshing the linked session, kept free of I/O so
/// they can be tested. Three extension processes share the session through
/// the App Group keychain, and the app (outside RefreshLock) can replace or
/// clear it at any moment: the keychain is the truth, memory only a cache.
enum RefreshPolicy {
  enum Before: Equatable {
    /// The keychain is empty: the app signed out. Never refresh from memory.
    case signedOut
    /// Someone saved a newer session since the failing request was sent.
    case adopt(LinkedSession)
    /// Still the session that failed: refresh it, with the stored token.
    case refresh(LinkedSession)
  }

  static func before(disk: LinkedSession?, failedAccess: String) -> Before {
    guard let disk else { return .signedOut }
    return disk.access != failedAccess ? .adopt(disk) : .refresh(disk)
  }

  enum After: Equatable {
    case save(LinkedSession)
    case adopt(LinkedSession)
    case signedOut
  }

  /// The server accepted the refresh of `used`; `diskNow` is the keychain read
  /// again afterwards. A change by the app during the request wins.
  static func afterSuccess(diskNow: LinkedSession?, used: LinkedSession, next: LinkedSession) -> After {
    guard let diskNow else { return .signedOut }
    return diskNow.refresh != used.refresh ? .adopt(diskNow) : .save(next)
  }

  /// The server rejected the refresh of `used`.
  static func afterRejected(diskNow: LinkedSession?, used: LinkedSession) -> After {
    if let diskNow, diskNow.refresh != used.refresh { return .adopt(diskNow) }
    return .signedOut
  }

  enum Response: Equatable {
    case ok
    case refreshAndRetry
    case signedOut
    case failed
  }

  /// What an API status means for the caller. A 401 straight after a refresh
  /// means the session is gone (say "sign in"), not a server error message.
  static func response(status: Int, alreadyRetried: Bool) -> Response {
    if (200..<300).contains(status) { return .ok }
    if status == 401 { return alreadyRetried ? .signedOut : .refreshAndRetry }
    return .failed
  }
}
