// When iOS takes the background time back, the activity must release its
// waiting thread and tell the owner (so an upload can be stopped cleanly).
import Foundation

var failures = 0
let expired = DispatchSemaphore(value: 0)
let released = DispatchSemaphore(value: 0)

let activity = ExpiringActivity(reason: "test", onExpire: { expired.signal() }, begin: { _, block in
  DispatchQueue.global().async { block(false); released.signal() }   // holds until end/expiry
  DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { block(true) }  // system reclaims time
})

if expired.wait(timeout: .now() + 2) == .timedOut { print("FAIL: onExpire not called"); failures += 1 }
if released.wait(timeout: .now() + 2) == .timedOut { print("FAIL: waiting thread not released on expiry"); failures += 1 }
activity.end()  // a later end() must be harmless

// A normal run: end() releases the hold, onExpire never fires.
var fired = false
let held = DispatchSemaphore(value: 0)
let normal = ExpiringActivity(reason: "test", onExpire: { fired = true }, begin: { _, block in
  DispatchQueue.global().async { block(false); held.signal() }
})
normal.end()
if held.wait(timeout: .now() + 2) == .timedOut { print("FAIL: end() did not release"); failures += 1 }
if fired { print("FAIL: onExpire fired without expiry"); failures += 1 }

if failures > 0 { exit(1) }
print("PASS: expiring activity")
