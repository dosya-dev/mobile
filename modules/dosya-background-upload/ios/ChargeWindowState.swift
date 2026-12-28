import Foundation

enum ChargeWindowKind: String {
  /// The processing window iOS gives on a charger with a connection.
  case charge
  /// The short app-refresh window, enough for a settle.
  case refresh
}

/// The one window JS may have open, and the events about it. Knows nothing of
/// BackgroundTasks, so it compiles and is tested on macOS; ChargeWindows owns
/// the scheduler side.
///
/// Events are buffered until JS listens for them: a cold background launch
/// opens the window long before the JS runtime subscribes. A window that ends
/// takes its buffered events with it, so a late listener is never handed a
/// dead one.
final class ChargeWindowState {
  static let windowEvent = "onChargeWindow"
  static let expiringEvent = "onChargeWindowExpiring"

  private struct Window {
    let id: UUID
    let kind: ChargeWindowKind
    var deadline: Date
    let complete: (Bool) -> Void
  }

  /// How long JS has to end a window once iOS takes it back.
  private let expiryGrace: TimeInterval
  private let lock = NSLock()
  private var window: Window?
  private var pending: [(name: String, body: [String: Any])] = []
  private var listening: Set<String> = []
  private var emitter: ((String, [String: Any]) -> Void)?

  init(expiryGrace: TimeInterval = 2) {
    self.expiryGrace = expiryGrace
  }

  // MARK: Window

  /// False when a window is already open: `chargeWindowDone` names no window,
  /// so JS can only ever hold one. `complete` runs exactly once for a window
  /// this accepts, and never for one it refuses.
  func open(id: UUID, kind: ChargeWindowKind, length: TimeInterval, complete: @escaping (Bool) -> Void) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard window == nil else { return false }
    let now = Date()
    let deadline = now.addingTimeInterval(length)
    window = Window(id: id, kind: kind, deadline: deadline, complete: complete)
    emit(Self.windowEvent, [
      "kind": kind.rawValue,
      "deadlineMs": deadline.timeIntervalSince1970 * 1000,
      "openedAt": now.timeIntervalSince1970 * 1000,
    ])
    return true
  }

  /// iOS is taking the window back.
  func expire(_ id: UUID) {
    lock.lock()
    guard let current = window, current.id == id else {
      // Already ended through `chargeWindowDone`.
      lock.unlock()
      return
    }
    if pending.contains(where: { $0.name == Self.windowEvent }) {
      // JS never saw this window. Nobody will answer the expiring event, and
      // handing the window out now would hand out a dead one. Checked and
      // removed under one lock, so a flush cannot slip in between.
      window = nil
      pending.removeAll()
      lock.unlock()
      current.complete(false)
      return
    }
    window?.deadline = min(current.deadline, Date().addingTimeInterval(expiryGrace))
    emit(Self.expiringEvent, ["kind": current.kind.rawValue])
    lock.unlock()
    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + expiryGrace) { [weak self] in
      // A no-op when JS ended the window in time.
      self?.close(id, success: false)
    }
  }

  /// JS is done. A no-op when no window is open.
  func done() {
    close(nil, success: true)
  }

  /// Ends the open window, or only the one named by `id`. Taking it out under
  /// the lock is what makes `complete` run once.
  private func close(_ id: UUID?, success: Bool) {
    lock.lock()
    guard let current = window, id == nil || current.id == id else {
      lock.unlock()
      return
    }
    window = nil
    pending.removeAll()
    lock.unlock()
    current.complete(success)
  }

  /// -1 when no window is open, 0 once its deadline has passed.
  func remainingMs() -> Double {
    lock.lock()
    defer { lock.unlock() }
    guard let window else { return -1 }
    return max(0, window.deadline.timeIntervalSinceNow * 1000)
  }

  // MARK: Scheduling

  /// The begin date for a new request, which replaces a pending one with the
  /// same identifier. A pending request keeps its earlier date, or asking
  /// again and again would push the window away each time. A request whose
  /// date is before the last window opened is the one that window came from
  /// (iOS may still list it), not one that is waiting.
  static func beginDate(delay: TimeInterval, pending: Date?, lastOpened: Date?, now: Date = Date()) -> Date {
    let fresh = now.addingTimeInterval(delay)
    guard let pending else { return fresh }
    if let lastOpened, pending <= lastOpened { return fresh }
    return min(pending, fresh)
  }

  // MARK: Events

  func attach(_ emitter: @escaping (String, [String: Any]) -> Void) {
    lock.lock()
    self.emitter = emitter
    lock.unlock()
  }

  /// The module went away (JS reload): forget the listeners; events buffer again.
  func detach() {
    lock.lock()
    emitter = nil
    listening.removeAll()
    lock.unlock()
  }

  func startListening(_ name: String) {
    lock.lock()
    listening.insert(name)
    let flush = pending.filter { $0.name == name }
    pending.removeAll { $0.name == name }
    // Sent under the lock, so an emit racing this flush cannot overtake it.
    // The emitter only queues the event for JS and never calls back in here.
    for event in flush { emitter?(event.name, event.body) }
    lock.unlock()
  }

  func stopListening(_ name: String) {
    lock.lock()
    listening.remove(name)
    lock.unlock()
  }

  /// Callers hold `lock`.
  private func emit(_ name: String, _ body: [String: Any]) {
    if listening.contains(name), let emitter {
      emitter(name, body)
    } else {
      pending.append((name: name, body: body))
    }
  }
}
