import Foundation

var failures = 0
func check(_ ok: Bool, _ name: String) {
  if !ok { failures += 1; print("FAIL: \(name)") }
}

final class Recorder {
  private let lock = NSLock()
  private var _events: [(name: String, body: [String: Any])] = []
  private var _completions: [Bool] = []
  var events: [String] { lock.lock(); defer { lock.unlock() }; return _events.map { $0.name } }
  var firstBody: [String: Any]? { lock.lock(); defer { lock.unlock() }; return _events.first?.body }
  var completions: [Bool] { lock.lock(); defer { lock.unlock() }; return _completions }
  func event(_ name: String, _ body: [String: Any]) { lock.lock(); _events.append((name, body)); lock.unlock() }
  func complete(_ ok: Bool) { lock.lock(); _completions.append(ok); lock.unlock() }
}

let grace: TimeInterval = 0.2
func make(listen: Bool) -> (ChargeWindowState, Recorder) {
  let state = ChargeWindowState(expiryGrace: grace)
  let rec = Recorder()
  state.attach(rec.event)
  if listen {
    state.startListening(ChargeWindowState.windowEvent)
    state.startListening(ChargeWindowState.expiringEvent)
  }
  return (state, rec)
}

do { // buffered until JS listens for that event, delivered once
  let (state, rec) = make(listen: false)
  check(state.remainingMs() == -1, "no window: -1")
  check(state.open(id: UUID(), kind: .charge, length: 60, complete: rec.complete), "opens")
  state.startListening(ChargeWindowState.expiringEvent)
  check(rec.events.isEmpty, "other listener does not flush the window")
  state.startListening(ChargeWindowState.windowEvent)
  state.startListening(ChargeWindowState.windowEvent)
  check(rec.events == ["onChargeWindow"], "flushed once")
  let body = rec.firstBody ?? [:]
  check(body["kind"] as? String == "charge", "kind")
  if let opened = body["openedAt"] as? Double, let deadline = body["deadlineMs"] as? Double {
    check(abs(deadline - opened - 60_000) < 1, "epoch ms deadline")
  } else { check(false, "body has the times") }
  let left = state.remainingMs()
  check(left > 58_000 && left <= 60_000, "remaining")
}

do { // done completes once
  let (state, rec) = make(listen: true)
  let id = UUID()
  _ = state.open(id: id, kind: .refresh, length: 60, complete: rec.complete)
  state.done(); state.done(); state.expire(id)
  check(rec.completions == [true], "completed once by JS")
  check(state.remainingMs() == -1, "closed: -1")
  check(rec.events == ["onChargeWindow"], "no expiring event after done")
}

do { // a second window is refused while one is open
  let (state, rec) = make(listen: true)
  _ = state.open(id: UUID(), kind: .charge, length: 60, complete: rec.complete)
  let second = Recorder()
  check(!state.open(id: UUID(), kind: .refresh, length: 60, complete: second.complete), "second refused")
  state.done()
  check(rec.completions == [true] && second.completions.isEmpty, "only the first completed")
  check(state.open(id: UUID(), kind: .refresh, length: 60, complete: second.complete), "opens after the first closed")
}

do { // expiry JS answers in time
  let (state, rec) = make(listen: true)
  let id = UUID()
  _ = state.open(id: id, kind: .charge, length: 60, complete: rec.complete)
  state.expire(id)
  check(rec.events == ["onChargeWindow", "onChargeWindowExpiring"], "expiring event")
  check(state.remainingMs() <= grace * 1000, "expiry shortens the deadline")
  state.done()
  // The grace timer of the first window must not close the next one.
  let next = Recorder()
  _ = state.open(id: UUID(), kind: .refresh, length: 60, complete: next.complete)
  Thread.sleep(forTimeInterval: grace * 2)
  check(rec.completions == [true], "completed once within the grace")
  check(next.completions.isEmpty, "next window survives the old timer")
}

do { // expiry JS never answers
  let (state, rec) = make(listen: true)
  let id = UUID()
  _ = state.open(id: id, kind: .charge, length: 60, complete: rec.complete)
  state.expire(id)
  Thread.sleep(forTimeInterval: grace * 2)
  state.done()
  check(rec.completions == [false], "completed natively after the grace")
}

do { // expired before JS listened: dropped
  let (state, rec) = make(listen: false)
  let id = UUID()
  _ = state.open(id: id, kind: .charge, length: 60, complete: rec.complete)
  state.expire(id)
  check(rec.completions == [false], "unseen window completed at once")
  state.startListening(ChargeWindowState.windowEvent)
  state.startListening(ChargeWindowState.expiringEvent)
  check(rec.events.isEmpty, "a dead window is not handed out")
}

do { // after a JS reload events buffer again
  let (state, rec) = make(listen: true)
  state.detach()
  _ = state.open(id: UUID(), kind: .charge, length: 60, complete: rec.complete)
  check(rec.events.isEmpty, "buffered after detach")
  state.attach(rec.event)
  state.startListening(ChargeWindowState.windowEvent)
  check(rec.events == ["onChargeWindow"], "delivered to the new listener")
}

do { // begin dates
  let now = Date(timeIntervalSince1970: 100_000)
  func at(_ s: TimeInterval) -> Date { now.addingTimeInterval(s) }
  func date(_ pending: Date?, _ opened: Date?) -> Date {
    ChargeWindowState.beginDate(delay: 900, pending: pending, lastOpened: opened, now: now)
  }
  check(date(nil, nil) == at(900), "fresh")
  check(date(at(300), nil) == at(300), "pending keeps its earlier date")
  check(date(at(-300), nil) == at(-300), "a due request is not pushed back")
  check(date(at(5000), nil) == at(900), "a later date is brought forward")
  check(date(at(-300), at(-60)) == at(900), "the request that opened the last window is spent")
  check(date(at(300), at(-60)) == at(300), "a newer request still counts")
}

if failures > 0 { exit(1) }
print("charge-window: ok")
