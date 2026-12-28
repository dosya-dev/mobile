import Foundation

var failures = 0
func check(_ ok: Bool, _ name: String) {
  if !ok { failures += 1; print("FAIL: \(name)") }
}

/// iOS, as far as background tasks go.
final class System {
  var gives = true
  var window = false
  var live: Set<Int> = []
  var made = 0
  var expire: () -> Void = {}
  var expiresAtOnce = false
  func activity() -> LedgerActivity {
    LedgerActivity(
      linger: 0.05, isWindowOpen: { self.window },
      begin: { onExpire in
        guard self.gives else { return nil }
        self.made += 1
        self.live.insert(self.made)
        self.expire = onExpire
        if self.expiresAtOnce { onExpire() }
        return self.made
      },
      end: { self.live.remove($0) })
  }
}
func settle() { Thread.sleep(forTimeInterval: 0.2) }

do { // one task for a row of statements, gone soon after
  let s = System(), a = s.activity()
  for _ in 0..<20 { check(a.start(), "starts"); check(s.live.count == 1, "held while it runs"); a.finish() }
  check(s.made == 1, "one task for all")
  settle()
  check(s.live.isEmpty, "let go")
  check(a.start() && s.made == 2, "a new one later")
  settle()
  check(s.live == [2], "kept for as long as the statement takes")
  a.finish(); settle()
  check(s.live.isEmpty, "let go again")
}

do { // iOS wants the time back
  let s = System(), a = s.activity()
  check(a.start() && a.start(), "two at once")
  s.expire()
  check(s.live.count == 1 && !a.start(), "nothing new starts, the task stays for the two")
  a.finish()
  check(s.live.count == 1, "one to go")
  a.finish()
  check(s.live.isEmpty, "ends with the last statement, without a pause")
  s.gives = false
  check(!a.start(), "none to be had")
  s.gives = true
  check(a.start(), "awake again")
  a.finish()
  s.expire()
  check(s.live.isEmpty, "expiry between statements ends it at once")
}

do { // time that is over before it began
  let s = System(), a = s.activity()
  s.expiresAtOnce = true
  check(!a.start() && s.live.isEmpty, "refused, and the task is ended")
  s.expiresAtOnce = false
  check(a.start(), "asked again")
  a.finish()
}

do { // a window of its own keeps the process awake
  let s = System(), a = s.activity()
  s.gives = false; s.window = true
  check(a.start(), "runs in a window")
  a.finish(); settle()
  s.window = false
  check(!a.start(), "and not after it")
}

if failures > 0 { exit(1) }
print("ledger-activity: ok")
