import Foundation

/// Serializes linked-session refreshes across every dosya extension process.
///
/// The Files location, the iMessage app and the Share Extension all hold the
/// same linked session (one App Group keychain entry). Two of them refreshing
/// at once would rotate one refresh token twice; the server keeps one
/// generation of grace, so the loser would be signed out. Holding this lock
/// while re-reading the keychain and refreshing makes the second process find
/// the first one's new token instead of spending the old one.
enum RefreshLock {
  /// Gives up after this long rather than hang an extension behind a stuck peer.
  /// Longer than the holder's worst case: two refresh attempts at the client's
  /// 60 s request timeout plus the 2 s pause between them.
  static let timeout: TimeInterval = 150

  static var defaultPath: String? {
    FileManager.default
      .containerURL(forSecurityApplicationGroupIdentifier: "group.dev.dosya.app")?
      .appendingPathComponent("linked-session.lock").path
  }

  struct Timeout: Error {}

  /// Runs `body` holding an exclusive flock on `path`. Polls with LOCK_NB so a
  /// waiting extension never blocks a Swift concurrency thread.
  static func withLock<T>(at path: String? = defaultPath, _ body: () async throws -> T) async throws -> T {
    guard let path else { return try await body() }
    // Never be suspended while holding the lock (see ExpiringActivity). Begun
    // first and ended last: defers run in reverse, so it outlives the unlock.
    let activity = ExpiringActivity(reason: "Refreshing dosya sign-in")
    defer { activity.end() }
    let fd = open(path, O_CREAT | O_RDWR, 0o600)
    guard fd >= 0 else { return try await body() }
    defer { close(fd) }
    let deadline = Date().addingTimeInterval(timeout)
    while flock(fd, LOCK_EX | LOCK_NB) != 0 {
      guard Date() < deadline else { throw Timeout() }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    defer { flock(fd, LOCK_UN) }
    return try await body()
  }
}
