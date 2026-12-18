import Foundation

// App lock (the PIN / Face ID gate in the app) as the extensions see it.
//
// The gate lives in the app's React tree. The Files, Messages and share
// extensions are other processes holding their own linked session, so without
// this they kept listing, downloading, deleting and sharing files while the app
// itself sat at its PIN pad (bounty report 2026-12-11, the same hole Strix F51
// closed for CarPlay and Siri).
//
// The app cannot tell an extension "I just locked": "Lock after" runs out while
// the app is suspended, and nothing of ours runs at that moment. So the app
// writes down the facts it does know (modules/dosya-files-provider/ios,
// `setAppLock`), in the App Group defaults, and each extension works out the
// answer from the clock when it is asked for something.
//
// The key and the record's field names must stay identical to
// modules/dosya-files-provider/ios/DosyaFilesProviderModule.swift.

/// What the app last wrote about its lock.
struct AppLockRecord: Codable, Equatable {
  /// A PIN (or the older biometric-only lock) is set. False = no App lock.
  var enabled: Bool
  /// The gate is showing the app, not the PIN pad.
  var open: Bool
  /// "Lock after", in milliseconds.
  var lockAfterMs: Double
  /// Wall clock (ms since 1970) at which the open app left the foreground;
  /// nil while it is in front.
  var awaySince: Double?
  /// The continuous clock (ms since boot, sleep included) when `awaySince`
  /// began, or when the record was written if the app is in front.
  var stampedUptimeMs: Double

  func isLocked(nowMs: Double, uptimeMs: Double) -> Bool {
    guard enabled else { return false }
    guard open else { return true }
    // The phone restarted since the app wrote this. The app's next launch is a
    // cold start, which always locks.
    if uptimeMs < stampedUptimeMs { return true }
    guard let awaySince else { return false }
    let away = nowMs - awaySince
    // Negative = the clock was set back; never let that skip the lock (as the gate).
    if away < 0 || away >= lockAfterMs { return true }
    // The wall clock can be set back by whoever holds the phone; this one cannot.
    return uptimeMs - stampedUptimeMs >= lockAfterMs
  }
}

enum AppLock {
  static let defaultsKey = "applock.state"

  /// Milliseconds since boot, counting time asleep.
  static func uptimeMs() -> Double {
    Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1_000_000
  }

  /// No record = an app that has never had a lock to report (or predates this):
  /// open, exactly as before. A record that cannot be read fails closed.
  static func isLocked(stored: Data?, nowMs: Double, uptimeMs: Double) -> Bool {
    guard let stored else { return false }
    guard let record = try? JSONDecoder().decode(AppLockRecord.self, from: stored) else { return true }
    return record.isLocked(nowMs: nowMs, uptimeMs: uptimeMs)
  }

  /// True while the app's lock is holding dosya closed. Checked where an
  /// operation STARTS: an upload already running when "Lock after" runs out
  /// finishes, like one the app itself started.
  static func isLocked() -> Bool {
    let stored = UserDefaults(suiteName: SharedConstants.appGroup)?.data(forKey: defaultsKey)
    return isLocked(stored: stored, nowMs: Date().timeIntervalSince1970 * 1000, uptimeMs: uptimeMs())
  }
}
