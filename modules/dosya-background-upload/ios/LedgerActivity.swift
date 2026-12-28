import Foundation

/// Keeps iOS from suspending the app in the middle of a statement on the
/// ledger: a process suspended with a lock on a file in the shared container
/// is killed (0xdead10cc). A statement runs either inside a background task or
/// not at all, and waits in JS until the app is awake again.
///
/// Not a way to stay awake: the task ends a moment after the last statement,
/// and at once when iOS asks for it. Knows nothing of UIKit, so it compiles
/// and is tested on macOS.
final class LedgerActivity {
  /// Begins a background task, and calls the block when its time is over. Nil
  /// when iOS gives none.
  typealias Begin = (_ onExpire: @escaping () -> Void) -> Int?

  private let begin: Begin
  private let end: (Int) -> Void
  /// Whether iOS keeps the process awake for a window of its own.
  private let isWindowOpen: () -> Bool
  /// Statements come in rows, and a task for each would cost more than they do.
  private let linger: TimeInterval
  private let queue = DispatchQueue(label: "dev.dosya.background-upload.ledger-activity")

  private let lock = NSLock()
  private var running = 0
  private var task: Int?
  private var expiring = false
  /// Tells a task's own end from that of a later one.
  private var generation = 0

  init(linger: TimeInterval = 0.5, isWindowOpen: @escaping () -> Bool, begin: @escaping Begin, end: @escaping (Int) -> Void) {
    self.linger = linger
    self.isWindowOpen = isWindowOpen
    self.begin = begin
    self.end = end
  }

  /// False when the statement may not start now. Every true is answered with
  /// one `finish`. For one thread, the one JS runs on.
  func start() -> Bool {
    lock.lock()
    if task == nil {
      generation += 1
      expiring = false
      let mine = generation
      // Not with the lock held: the expiry of an older task may be waiting for
      // it on the main thread.
      lock.unlock()
      let begun = begin { [weak self] in self?.expire(mine) }
      lock.lock()
      task = begun
    }
    guard (task != nil && !expiring) || isWindowOpen() else {
      if expiring, running == 0 { endTask() } else { lock.unlock() }
      return false
    }
    running += 1
    lock.unlock()
    return true
  }

  func finish() {
    lock.lock()
    running = max(0, running - 1)
    guard running == 0, task != nil else { return lock.unlock() }
    if expiring { return endTask() }
    let mine = generation
    lock.unlock()
    queue.asyncAfter(deadline: .now() + linger) { [weak self] in
      guard let self else { return }
      self.lock.lock()
      if self.running == 0, self.generation == mine { self.endTask() } else { self.lock.unlock() }
    }
  }

  private func expire(_ mine: Int) {
    lock.lock()
    guard generation == mine else { return lock.unlock() }
    expiring = true
    // A statement under way is over in milliseconds, and ends the task then.
    // Without a task yet, `start` is about to see this.
    if running == 0, task != nil { endTask() } else { lock.unlock() }
  }

  /// Called with the lock held; lets go of it.
  private func endTask() {
    let ended = task
    task = nil
    expiring = false
    lock.unlock()
    if let ended { end(ended) }
  }
}
