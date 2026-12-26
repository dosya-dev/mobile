import Foundation
import Photos

/// Sends the whole library, or what the computer does not have of it yet.
///
/// One task walks the library and asks the computer which files are new;
/// a few others send them, each over its own connection. Sending starts with
/// the first page, long before a big library has been walked to its end.
final class TransferRun {
  private static let page = 200
  private static let attempts = 3

  private let token: String
  private let senders: Int
  private let connect: (TimeInterval) async throws -> ComputerLine
  /// Gets every line that is whole after its last use.
  private let release: (ComputerLine) -> Void
  private let allowICloud: Bool
  private let report: ([String: Any]) -> Void

  private let lock = NSLock()
  private var waiting: [PhotoItem] = []
  private var planned = false
  private var files = 0, bytes: Int64 = 0
  private var filesDone = 0, bytesDone: Int64 = 0
  private var already = 0, failed = 0
  private var takenAt: Double?
  private var stop: TransferError?
  private var lastReport = Date.distantPast
  private let started = Date()

  convenience init(target: ComputerTarget, allowICloud: Bool, report: @escaping ([String: Any]) -> Void) {
    self.init(token: target.token, senders: 4, allowICloud: allowICloud,
              connect: { try await ComputerConnection.open(target, timeout: $0) }, release: { $0.close() }, report: report)
  }

  /// A page has four lines: one for the questions, three for the files.
  convenience init(page: PageServer, allowICloud: Bool, report: @escaping ([String: Any]) -> Void) {
    self.init(token: "", senders: 3, allowICloud: allowICloud,
              connect: { try await page.line(timeout: $0) }, release: { ($0 as? PageLine).map(page.putBack) }, report: report)
  }

  private init(token: String, senders: Int, allowICloud: Bool, connect: @escaping (TimeInterval) async throws -> ComputerLine,
               release: @escaping (ComputerLine) -> Void, report: @escaping ([String: Any]) -> Void) {
    self.token = token
    self.senders = senders
    self.connect = connect
    self.release = release
    self.allowICloud = allowICloud
    self.report = report
  }

  /// Returns the final figures. `outcome`: done, cancelled, disconnected, disk_full, not_paired.
  func run() async -> [String: Any] {
    await withTaskGroup(of: Void.self) { group in
      group.addTask { await self.plan() }
      for _ in 0..<senders { group.addTask { await self.sendLoop() } }
    }
    let outcome: String
    switch lock.withLock({ stop }) {
    case nil: outcome = Task.isCancelled ? "cancelled" : "done"
    case .refused(507, _): outcome = "disk_full"
    case .refused(401, _): outcome = "not_paired"
    default: outcome = Task.isCancelled ? "cancelled" : "disconnected"
    }
    if outcome == "done", let line = try? await connect(5) {
      _ = try? await line.json("/v1/done", token: token, ["failed": figures()["failed"] ?? 0])
      release(line)
    }
    return figures().merging(["outcome": outcome]) { $1 }
  }

  private var stopped: Bool { Task.isCancelled || lock.withLock { stop != nil } }

  // MARK: What to send

  private func plan() async {
    defer { lock.withLock { planned = true } }
    let assets = PhotoItems.library()
    var line: ComputerLine?
    defer { if let line { release(line) } }
    var index = 0
    while index < assets.count && !stopped {
      let upper = min(index + Self.page, assets.count)
      let items = autoreleasepool { (index..<upper).flatMap { PhotoItems.of(assets.object(at: $0)) } }
      index = upper
      var attempt = 1
      while !stopped {
        do {
          let open: ComputerLine
          if let line { open = line } else { open = try await connect(15) }
          line = open
          let have = try await open.json("/v1/check", token: token, ["items": items.map(\.key)])["have"] as? [Bool] ?? []
          let new = items.enumerated().filter { $0.offset >= have.count || !have[$0.offset] }.map(\.element)
          let total = lock.withLock { () -> (Int, Int64) in
            waiting.append(contentsOf: new)
            files += new.count
            bytes += new.reduce(0) { $0 + $1.size }
            already += items.count - new.count
            return (files, bytes)
          }
          _ = try await open.json("/v1/plan", token: token, ["files": total.0, "bytes": total.1, "planning": index < assets.count])
          break
        } catch {
          line?.close()
          line = nil
          guard retry(error, &attempt) else { return }
        }
      }
      tell()
    }
  }

  // MARK: Sending

  private func next() -> (item: PhotoItem?, finished: Bool) {
    lock.withLock {
      // Taken from the front: newest first, as the library was walked.
      if !waiting.isEmpty { return (waiting.removeFirst(), false) }
      return (nil, planned)
    }
  }

  private func sendLoop() async {
    var line: ComputerLine?
    defer { if let line { release(line) } }
    while !stopped {
      let (item, finished) = next()
      guard let item else {
        if finished { return }
        try? await Task.sleep(nanoseconds: 50_000_000)
        continue
      }
      var attempt = 1
      while !stopped {
        var sent: Int64 = 0
        do {
          let open: ComputerLine
          if let line { open = line } else { open = try await connect(15) }
          line = open
          let keepOpen = try await send(item, over: open) { sent += $0 }
          if !keepOpen { open.close(); line = nil }
          lock.withLock {
            filesDone += 1
            takenAt = item.takenAt ?? takenAt
          }
          break
        } catch {
          // A connection with half a file on it cannot carry another.
          line?.close()
          line = nil
          lock.withLock { bytesDone -= sent }
          if case TransferError.refused(409, _) = error {
            // The computer has not noticed yet that the last try broke off.
            try? await Task.sleep(nanoseconds: 1_000_000_000)
          }
          if isAboutTheFile(error, lastTry: attempt >= Self.attempts) {
            lock.withLock { failed += 1 }
            break
          }
          guard retry(error, &attempt) else { break }
        }
      }
      tell()
    }
  }

  private func send(_ item: PhotoItem, over line: ComputerLine, count: @escaping (Int64) -> Void) async throws -> Bool {
    try line.beginFile(token: token, meta: item.meta)
    // Listening while sending: "disk full" comes in the middle of a video.
    let answering = Task { try await line.readAnswerStoppingBody() }
    defer { answering.cancel() }
    var total: Int64 = 0
    try await PhotoItems.read(item, allowICloud: allowICloud) { [self] data in
      try line.sendChunk(data)
      total += Int64(data.count)
      count(Int64(data.count))
      lock.withLock { bytesDone += Int64(data.count) }
      tell()
    }
    try line.endFile()
    let answer = try await answering.value
    let body = (try? JSONSerialization.jsonObject(with: answer.body)) as? [String: Any] ?? [:]
    guard answer.status == 200 else { throw TransferError.refused(status: answer.status, code: body["error"] as? String ?? "failed") }
    // The computer says how much it wrote. Anything else than all of it is a failure.
    guard (body["bytes"] as? NSNumber)?.int64Value == total else { throw TransferError.disconnected }
    guard answer.keepOpen, let slot = body["preview"] as? NSNumber else { return answer.keepOpen }
    // The file is there. A picture that does not make it costs a grey square
    // on the computer's screen and at most this connection.
    guard let image = autoreleasepool(invoking: { Preview.jpeg(id: item.id) }) else { return true }
    do { _ = try await line.json("/v1/preview", token: token, ["slot": slot, "image": image]) } catch { return false }
    return true
  }

  /// One unreadable photo must not stop the thousands behind it.
  private func isAboutTheFile(_ error: Error, lastTry: Bool) -> Bool {
    switch error {
    case TransferError.refused(401, _), TransferError.refused(507, _): return false
    case TransferError.refused where lastTry: return true
    case TransferError.unreadable, TransferError.refused(400, _), TransferError.refused(413, _), TransferError.refused(415, _): return true
    default: return false
    }
  }

  private func retry(_ error: Error, _ attempt: inout Int) -> Bool {
    let known = error as? TransferError ?? .disconnected
    if case .cancelled = known { return false }
    var final = attempt >= Self.attempts
    if case .refused(let status, _) = known, status == 401 || status == 507 { final = true }
    if final { lock.withLock { if stop == nil { stop = known } } }
    attempt += 1
    return !final
  }

  // MARK: Figures

  private func figures() -> [String: Any] {
    lock.withLock {
      ["planning": !planned, "files": files, "bytes": bytes, "filesDone": filesDone, "bytesDone": bytesDone,
       "already": already, "failed": failed, "seconds": Date().timeIntervalSince(started),
       "takenAt": takenAt as Any? ?? NSNull()]
    }
  }

  private func tell() {
    let due = lock.withLock { () -> Bool in
      guard Date().timeIntervalSince(lastReport) > 0.25 else { return false }
      lastReport = Date()
      return true
    }
    if due { report(figures()) }
  }
}

private extension NSLock {
  func withLock<T>(_ body: () -> T) -> T { lock(); defer { unlock() }; return body() }
}
