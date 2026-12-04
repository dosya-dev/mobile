// One dropped request must not fail a 2 GB upload: each part is retried.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, _ line: Int = #line) { if !ok { print("FAIL line \(line): \(what)"); failures += 1 } }
struct Boom: Error {}

// Retries a transient failure, then succeeds.
var calls = 0
var slept: [Int] = []
let value = try await Retry.run(attempts: 3, sleep: { slept.append($0) }) { () async throws -> Int in
  calls += 1
  if calls < 3 { throw DosyaAPIFailure.unreachable }
  return 42
}
check(value == 42 && calls == 3, "retried until success")
check(slept == [1, 2], "backs off 1 s then 2 s, got \(slept)")

// Gives up after the last attempt with the last error.
calls = 0
do {
  _ = try await Retry.run(attempts: 3, sleep: { _ in }) { () async throws -> Int in calls += 1; throw APIError(method: "PUT", status: 503, message: "busy", code: nil, currentVersion: nil) }
  check(false, "should throw")
} catch let e as APIError { check(e.status == 503 && calls == 3, "three tries then the 503") }

// Never retries what another try cannot fix.
for error in [APIError(method: "PUT", status: 403, message: "no", code: nil, currentVersion: nil) as Error, CancellationError(), DosyaAPIFailure.notSignedIn, Boom()] {
  calls = 0
  _ = try? await Retry.run(attempts: 3, sleep: { _ in }) { () async throws -> Int in calls += 1; throw error }
  check(calls == 1, "no retry for \(error)")
}
check(Retry.isTransient(APIError(method: "PUT", status: 429, message: "", code: nil, currentVersion: nil)), "429 is transient")

if failures > 0 { exit(1) }
print("PASS: part retry")
