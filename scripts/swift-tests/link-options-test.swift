// The iMessage link options: what a Free plan may pick, and the password floor.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, _ line: Int = #line) { if !ok { print("FAIL line \(line): \(what)"); failures += 1 } }

// Free: Never and everything past 7 days is gone; the default stays (the server clamps it).
check(LinkOptions.expiryChoices(isFreePlan: true) == [nil, 1, 7], "free choices, got \(LinkOptions.expiryChoices(isFreePlan: true))")
// Paid, or not known yet: every choice, as before.
check(LinkOptions.expiryChoices(isFreePlan: false) == LinkOptions.expiryChoices, "paid keeps every choice")
check(LinkOptions.expiryChoices(isFreePlan: nil) == LinkOptions.expiryChoices, "unknown keeps every choice")
check(LinkOptions.isLockedOnFree(0) && LinkOptions.isLockedOnFree(30) && LinkOptions.isLockedOnFree(90), "never, 30 and 90 locked")
check(!LinkOptions.isLockedOnFree(nil) && !LinkOptions.isLockedOnFree(1) && !LinkOptions.isLockedOnFree(7), "default, 1 and 7 open")

// A longer choice made before the plan was known falls back to the default on Free only.
var options = LinkOptions(password: "", expiresInDays: 0)
options.applyPlan(isFreePlan: false)
check(options.expiresInDays == 0, "paid keeps Never")
options.applyPlan(isFreePlan: nil)
check(options.expiresInDays == 0, "unknown keeps Never")
options.applyPlan(isFreePlan: true)
check(options.expiresInDays == nil, "free drops Never to the default")
options.expiresInDays = 7
options.applyPlan(isFreePlan: true)
check(options.expiresInDays == 7, "free keeps 7 days")

// /api/me: plan.id "free" is Free; another plan is not; no plan says nothing.
func me(_ json: String) -> Bool?? { try? JSONDecoder().decode(MeResponse.self, from: Data(json.utf8)).isFreePlan }
check(me(#"{"ok":true,"user":{"id":"u","plan":{"id":"free","name":"Free"}}}"#) == .some(true), "free plan")
check(me(#"{"ok":true,"user":{"id":"u","plan":{"id":"pro","name":"Pro"}}}"#) == .some(false), "paid plan")
check(me(#"{"ok":true,"user":{"id":"u"}}"#) == .some(nil), "no plan field is unknown")

// Password floor, counted as the server counts.
func short(_ p: String) -> Bool { LinkOptions(password: p).passwordTooShort }
check(!short(""), "no password is not too short")
check(!short("   "), "blank is no password")
check(short("1234567"), "7 characters too short")
check(!short("12345678"), "8 characters fine")
check(short("  1234567  "), "spaces around do not count")
check(short("1234567\u{200B}"), "a zero-width character does not count")
check(short("1234\u{0}\u{0}\u{0}\u{0}"), "NUL bytes do not count")

if failures > 0 { exit(1) }
print("PASS: link options")
