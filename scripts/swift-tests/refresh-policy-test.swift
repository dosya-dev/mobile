// Decisions around refreshing the linked session that three processes share.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, _ line: Int = #line) {
  if !ok { print("FAIL line \(line): \(what)"); failures += 1 }
}
func s(_ a: String, _ r: String) -> LinkedSession { LinkedSession(access: a, refresh: r, apiBaseUrl: "https://api", userId: "u1") }

// Before refreshing
check(RefreshPolicy.before(disk: nil, failedAccess: "a1") == .signedOut,
      "empty keychain = the app signed out: never refresh from memory")
check(RefreshPolicy.before(disk: s("a2", "r2"), failedAccess: "a1") == .adopt(s("a2", "r2")),
      "someone saved a newer session: use it")
check(RefreshPolicy.before(disk: s("a1", "r1"), failedAccess: "a1") == .refresh(s("a1", "r1")),
      "still the failed session: refresh with the stored token")

// After the server accepted the refresh
check(RefreshPolicy.afterSuccess(diskNow: s("a1", "r1"), used: s("a1", "r1"), next: s("a3", "r3")) == .save(s("a3", "r3")),
      "nothing changed meanwhile: save the new tokens")
check(RefreshPolicy.afterSuccess(diskNow: s("a9", "r9"), used: s("a1", "r1"), next: s("a3", "r3")) == .adopt(s("a9", "r9")),
      "the app minted a session during the request: never overwrite it")
check(RefreshPolicy.afterSuccess(diskNow: nil, used: s("a1", "r1"), next: s("a3", "r3")) == .signedOut,
      "the app signed out during the request: do not write tokens back")

// After the server rejected the refresh
check(RefreshPolicy.afterRejected(diskNow: s("a9", "r9"), used: s("a1", "r1")) == .adopt(s("a9", "r9")),
      "rejected but the app replaced it: use the replacement")
check(RefreshPolicy.afterRejected(diskNow: s("a1", "r1"), used: s("a1", "r1")) == .signedOut,
      "rejected and unchanged: the session is dead")

// What an API answer means for the caller
check(RefreshPolicy.response(status: 200, alreadyRetried: false) == .ok, "2xx ok")
check(RefreshPolicy.response(status: 401, alreadyRetried: false) == .refreshAndRetry, "first 401: refresh, retry once")
check(RefreshPolicy.response(status: 401, alreadyRetried: true) == .signedOut,
      "401 again right after a refresh: signed out, not a server message")
check(RefreshPolicy.response(status: 403, alreadyRetried: false) == .failed, "other statuses are API errors")

if failures > 0 { exit(1) }
print("PASS: refresh policy")
