import FileProvider
import Foundation

// The writing half of targets/_core/AppLock.swift, which has the why. JS
// (src/filesProvider/appLock.ts) reports what AppLockGate knows; this stores it
// in the App Group defaults where the Files, Messages and share extensions read
// it, and tells Files when the answer changes.
//
// The suite, the key and the record's field names must stay identical to
// targets/_core/AppLock.swift (and the suite and domain to
// DosyaFilesProviderModule.swift). The app and the extensions are separate
// binaries: a mismatch builds fine and the extensions simply never lock.
private let appLockSuite = "group.dev.dosya.app"
private let appLockDefaultsKey = "applock.state"
private let appLockDomainIdentifier = NSFileProviderDomainIdentifier("dosya")
private let appLockDomainDisplayName = "dosya.dev"

/// What JS sends: {enabled, open, lockAfter (seconds), awaySince (ms or null)}.
struct AppLockReport: Decodable {
  let enabled: Bool
  let open: Bool
  let lockAfter: Double
  let awaySince: Double?
}

/// What is stored. Same shape and same rule as the extensions' copy.
struct AppLockRecord: Codable, Equatable {
  var enabled: Bool
  var open: Bool
  var lockAfterMs: Double
  var awaySince: Double?
  var stampedUptimeMs: Double

  func isLocked(nowMs: Double, uptimeMs: Double) -> Bool {
    guard enabled else { return false }
    guard open else { return true }
    if uptimeMs < stampedUptimeMs { return true }
    guard let awaySince else { return false }
    let away = nowMs - awaySince
    if away < 0 || away >= lockAfterMs { return true }
    return uptimeMs - stampedUptimeMs >= lockAfterMs
  }

  /// The boot-clock stamp is taken here, and kept from `previous` while the
  /// app is still away since the same moment, so writing the record again does
  /// not restart that clock.
  init(report: AppLockReport, previous: AppLockRecord?, uptimeMs: Double) {
    enabled = report.enabled
    open = report.open
    lockAfterMs = report.lockAfter * 1000
    awaySince = report.awaySince
    if let previous, let since = report.awaySince, previous.awaySince == since, previous.stampedUptimeMs <= uptimeMs {
      stampedUptimeMs = previous.stampedUptimeMs
    } else {
      stampedUptimeMs = uptimeMs
    }
  }
}

enum AppLockWriter {
  enum Failure: Error, LocalizedError {
    case malformed
    case noSharedDefaults

    var errorDescription: String? {
      switch self {
      case .malformed: return "App lock JSON is incomplete"
      case .noSharedDefaults: return "The App Group defaults are not available"
      }
    }
  }

  /// Stores the report. Returns whether the extensions were locked before and
  /// are locked now, so the caller only bothers Files on a change.
  static func write(_ json: String, defaults: UserDefaults?, nowMs: Double, uptimeMs: Double) throws -> (before: Bool, after: Bool) {
    guard let report = try? JSONDecoder().decode(AppLockReport.self, from: Data(json.utf8)) else { throw Failure.malformed }
    guard let defaults else { throw Failure.noSharedDefaults }
    let stored = defaults.data(forKey: appLockDefaultsKey)
    let previous = stored.flatMap { try? JSONDecoder().decode(AppLockRecord.self, from: $0) }
    // Stored but unreadable counts as locked, as it does for the extensions.
    let before = stored != nil && (previous?.isLocked(nowMs: nowMs, uptimeMs: uptimeMs) ?? true)
    let next = AppLockRecord(report: report, previous: previous, uptimeMs: uptimeMs)
    defaults.set(try JSONEncoder().encode(next), forKey: appLockDefaultsKey)
    return (before, next.isLocked(nowMs: nowMs, uptimeMs: uptimeMs))
  }

  /// `setAppLock` from JS.
  static func apply(_ json: String) throws {
    let change = try write(
      json,
      defaults: UserDefaults(suiteName: appLockSuite),
      nowMs: Date().timeIntervalSince1970 * 1000,
      // Milliseconds since boot, counting time asleep.
      uptimeMs: Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1_000_000
    )
    guard change.before != change.after else { return }
    signalFiles(locked: change.after)
  }

  /// Locked: have iOS poll now, so it gets "not authenticated" and Files shows
  /// that instead of waiting for its own schedule. Unlocked: that error is
  /// resolved, so iOS resumes what it paused, then polls.
  private static func signalFiles(locked: Bool) {
    guard #available(iOS 16.0, *) else { return }
    let domain = NSFileProviderDomain(identifier: appLockDomainIdentifier, displayName: appLockDomainDisplayName)
    guard let manager = NSFileProviderManager(for: domain) else { return }
    if locked {
      manager.signalEnumerator(for: .workingSet) { _ in }
    } else {
      manager.signalErrorResolved(NSFileProviderError(.notAuthenticated)) { _ in
        manager.signalEnumerator(for: .workingSet) { _ in }
      }
    }
  }
}
