import BackgroundTasks
import Foundation

/// The backup's own background windows: a processing task that needs a charger
/// and a connection, and a short app-refresh task. Shared by the app delegate
/// subscriber, which registers the handlers at launch before JS exists, and
/// the module, which talks to JS. The identifiers are ours alone; the shared
/// expo-background-task identifier is not touched here.
final class ChargeWindows {
  static let shared = ChargeWindows()

  static let chargeIdentifier = "dev.dosya.backup.charge"
  static let refreshIdentifier = "dev.dosya.backup.refresh"

  private static let chargeDelay: TimeInterval = 15 * 60
  private static let refreshDelay: TimeInterval = 30 * 60
  /// iOS names no end for a processing task; it ends one through the
  /// expiration handler. This is only the deadline JS plans against until
  /// then. How long the windows really are has not been measured on devices,
  /// so this is the figure the Personas reader uses.
  private static let chargeWindow: TimeInterval = 25 * 60
  /// iOS gives an app-refresh task about 30 seconds.
  private static let refreshWindow: TimeInterval = 25

  let state = ChargeWindowState()
  /// Submitting is a blocking call to the system daemon; kept off the JS
  /// thread, which is where `done` is called.
  private let queue = DispatchQueue(label: "dev.dosya.background-upload.windows", qos: .userInitiated)
  private let lock = NSLock()
  private var launched = false
  private var registered: Set<ChargeWindowKind> = []
  private var lastOpened: [ChargeWindowKind: Date] = [:]

  // MARK: Launch

  /// Called from didFinishLaunching. iOS kills the app on a second
  /// registration of the same identifier, so this runs once.
  func registerHandlers() {
    lock.lock()
    let already = launched
    launched = true
    lock.unlock()
    if already { return }
    for kind in [ChargeWindowKind.charge, .refresh] {
      let ok = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.identifier(kind), using: nil) { [weak self] task in
        guard let self else {
          task.setTaskCompleted(success: false)
          return
        }
        self.begin(task, kind: kind)
      }
      guard ok else {
        NSLog("[dosya-background-upload] \(Self.identifier(kind)) is not a permitted background task")
        continue
      }
      lock.lock()
      registered.insert(kind)
      lock.unlock()
    }
  }

  private func begin(_ task: BGTask, kind: ChargeWindowKind) {
    lock.lock()
    lastOpened[kind] = Date()
    lock.unlock()
    // Before first unlock after a reboot JS can read neither the ledger nor
    // the tokens, so it could not use the window and could not ask for the
    // next one. Ask again here instead.
    guard BackgroundUploadStore.shared.isUnlocked() else {
      giveBack(task, kind: kind)
      return
    }
    let id = UUID()
    let length = kind == .charge ? Self.chargeWindow : Self.refreshWindow
    let opened = state.open(id: id, kind: kind, length: length) { [queue] success in
      queue.async {
        // Before the task is completed: iOS may suspend the app right after.
        // A settle then follows even if the phone is not on a charger again.
        if kind == .charge { self.submit(.refresh, at: Date().addingTimeInterval(Self.refreshDelay)) }
        task.setTaskCompleted(success: success)
      }
    }
    guard opened else {
      // The other kind is open; JS never hears of this one.
      giveBack(task, kind: kind)
      return
    }
    task.expirationHandler = { [weak self] in self?.state.expire(id) }
  }

  /// Ends a task JS was never told about and asks for another in its place.
  private func giveBack(_ task: BGTask, kind: ChargeWindowKind) {
    submit(kind, at: Date().addingTimeInterval(Self.delay(kind)))
    task.setTaskCompleted(success: false)
  }

  // MARK: Scheduling

  /// Calling this while a request is pending keeps the pending one's date.
  /// False when iOS refuses the request (background refresh is off, or the
  /// identifier is not permitted).
  func schedule(_ kind: ChargeWindowKind, completion: @escaping (Bool) -> Void) {
    let identifier = Self.identifier(kind)
    BGTaskScheduler.shared.getPendingTaskRequests { requests in
      let pending = requests.first { $0.identifier == identifier }?.earliestBeginDate
      self.queue.async {
        self.lock.lock()
        let lastOpened = self.lastOpened[kind]
        self.lock.unlock()
        let date = ChargeWindowState.beginDate(delay: Self.delay(kind), pending: pending, lastOpened: lastOpened)
        completion(self.submit(kind, at: date))
      }
    }
  }

  @discardableResult
  private func submit(_ kind: ChargeWindowKind, at date: Date) -> Bool {
    // iOS stops an app it launches for a task that has no handler.
    lock.lock()
    let hasHandler = registered.contains(kind)
    lock.unlock()
    guard hasHandler else { return false }
    let request: BGTaskRequest
    switch kind {
    case .charge:
      let processing = BGProcessingTaskRequest(identifier: Self.chargeIdentifier)
      processing.requiresExternalPower = true
      processing.requiresNetworkConnectivity = true
      request = processing
    case .refresh:
      request = BGAppRefreshTaskRequest(identifier: Self.refreshIdentifier)
    }
    request.earliestBeginDate = date
    do {
      try BGTaskScheduler.shared.submit(request)
      return true
    } catch {
      NSLog("[dosya-background-upload] iOS refused \(Self.identifier(kind)): \(error)")
      return false
    }
  }

  private static func identifier(_ kind: ChargeWindowKind) -> String {
    kind == .charge ? chargeIdentifier : refreshIdentifier
  }

  private static func delay(_ kind: ChargeWindowKind) -> TimeInterval {
    kind == .charge ? chargeDelay : refreshDelay
  }
}
