// AppLockRecord: what the extensions conclude from the app's last report.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, _ line: Int = #line) { if !ok { print("FAIL line \(line): \(what)"); failures += 1 } }

let t0 = 1_800_000_000_000.0
func record(enabled: Bool = true, open: Bool = true, after: Double = 60_000, away: Double? = nil, stamp: Double = 5_000) -> AppLockRecord {
  AppLockRecord(enabled: enabled, open: open, lockAfterMs: after, awaySince: away, stampedUptimeMs: stamp)
}

// No lock configured: never locked, whatever else the record says.
check(!record(enabled: false, open: false).isLocked(nowMs: t0, uptimeMs: 6_000), "disabled is open")
check(!record(enabled: false, away: t0 - 999_999).isLocked(nowMs: t0, uptimeMs: 999_999), "disabled ignores the timer")

// Gate closed (PIN pad, cold start): locked.
check(record(open: false).isLocked(nowMs: t0, uptimeMs: 6_000), "closed gate is locked")

// Open and in front: not locked.
check(!record().isLocked(nowMs: t0, uptimeMs: 6_000), "open in front")

// Away: open until Lock after, then locked.
check(!record(away: t0).isLocked(nowMs: t0 + 59_999, uptimeMs: 5_000 + 59_999), "inside the window")
check(record(away: t0).isLocked(nowMs: t0 + 60_000, uptimeMs: 5_000 + 60_000), "window over")
check(record(after: 0, away: t0).isLocked(nowMs: t0, uptimeMs: 5_000), "immediately")

// Clock set back while away.
check(record(away: t0).isLocked(nowMs: t0 - 1, uptimeMs: 5_001), "negative away locks")
// Clock set back to inside the window after it ran out: the boot clock still knows.
check(record(away: t0).isLocked(nowMs: t0 + 10_000, uptimeMs: 5_000 + 3_600_000), "boot clock catches a rewound wall clock")

// Restart since the record was written.
check(record(stamp: 500_000).isLocked(nowMs: t0, uptimeMs: 1_000), "reboot locks an open record")
check(record(away: t0, stamp: 500_000).isLocked(nowMs: t0 + 1, uptimeMs: 1_000), "reboot locks an away record")

// Storage: nothing stored = no lock ever reported; unreadable = closed.
check(!AppLock.isLocked(stored: nil, nowMs: t0, uptimeMs: 0), "no record is open")
check(AppLock.isLocked(stored: Data("nope".utf8), nowMs: t0, uptimeMs: 0), "garbage fails closed")
let wire = Data(#"{"enabled":true,"open":true,"lockAfterMs":60000,"awaySince":null,"stampedUptimeMs":5000}"#.utf8)
check(!AppLock.isLocked(stored: wire, nowMs: t0, uptimeMs: 6_000), "decodes the module's JSON (null awaySince)")
let wireAway = Data(#"{"enabled":true,"open":true,"lockAfterMs":60000,"awaySince":1800000000000,"stampedUptimeMs":5000}"#.utf8)
check(AppLock.isLocked(stored: wireAway, nowMs: t0 + 60_000, uptimeMs: 65_000), "decodes the module's JSON (away)")
let wireNoAway = Data(#"{"enabled":true,"open":false,"lockAfterMs":60000,"stampedUptimeMs":5000}"#.utf8)
check(AppLock.isLocked(stored: wireNoAway, nowMs: t0, uptimeMs: 6_000), "a missing awaySince decodes")
check(AppLock.uptimeMs() > 0, "the boot clock runs")

if failures > 0 { print("FAIL: \(failures) app-lock checks"); exit(1) }
print("PASS: app lock")
