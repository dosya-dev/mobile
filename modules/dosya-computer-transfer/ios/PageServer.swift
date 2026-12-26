import CryptoKit
import Foundation
import Network

/// The way to a computer that has only a browser open.
///
/// A page cannot be called, so here the phone listens and the page opens a few
/// long requests ("lines"). Over a line go the same questions and files as to
/// the desktop app. The network is plain HTTP, because no certificate can be
/// had for a phone in a living room, so every frame is sealed with the key of
/// the QR code. The page's side, with the whole format: src/lib/phone-receive/line.ts.
final class PageServer {
  private static let maxConnections = 24
  private static let pingSeconds = 5.0

  private let listener: NWListener
  private let key: SymmetricKey
  private let queue = DispatchQueue(label: "dev.dosya.computer-transfer.page", qos: .userInitiated)
  private let lock = NSLock()
  private var connections: [ObjectIdentifier: NWConnection] = [:]
  private var lines: [String: PageLine] = [:]
  private var idle: [PageLine] = []
  private var waiting: [UUID: CheckedContinuation<PageLine, Error>] = [:]
  private var order: [UUID] = []
  private var closed = false
  private var pings: DispatchSourceTimer?

  private(set) var port: UInt16 = 0

  static func start(key: Data) async throws -> PageServer {
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.enableKeepalive = true
    tcp.keepaliveIdle = 10
    tcp.keepaliveInterval = 5
    tcp.keepaliveCount = 4
    tcp.connectionDropTime = 30
    let parameters = NWParameters(tls: nil, tcp: tcp)
    parameters.prohibitedInterfaceTypes = [.cellular]
    let server = PageServer(try NWListener(using: parameters), SymmetricKey(data: key))
    try await server.listen()
    return server
  }

  private init(_ listener: NWListener, _ key: SymmetricKey) {
    self.listener = listener
    self.key = key
  }

  private func listen() async throws {
    let once = Once()
    listener.newConnectionHandler = { [weak self] in self?.accept($0) }
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      listener.stateUpdateHandler = { [weak self] state in
        switch state {
        case .ready:
          self?.port = self?.listener.port?.rawValue ?? 0
          if once.first() { continuation.resume() }
        case .failed, .cancelled:
          if once.first() { continuation.resume(throwing: TransferError.unreachable) } else { self?.close() }
        default: break
        }
      }
      listener.start(queue: queue)
    }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + Self.pingSeconds, repeating: Self.pingSeconds)
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      self.lock.withLock { Array(self.lines.values) }.forEach { $0.ping() }
    }
    timer.resume()
    pings = timer
  }

  /// Where the page finds this phone, readable only with the key.
  func address() throws -> String {
    let json = try JSONSerialization.data(withJSONObject: ["hosts": Self.hosts(), "port": Int(port)])
    guard let sealed = try AES.GCM.seal(json, using: key).combined else { throw TransferError.unreachable }
    return sealed.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  func close() {
    let (open, waiters) = lock.withLock { () -> ([NWConnection], [CheckedContinuation<PageLine, Error>]) in
      closed = true
      defer { connections = [:]; waiting = [:]; order = []; idle = [] }
      return (Array(connections.values), Array(waiting.values))
    }
    pings?.cancel()
    listener.cancel()
    open.forEach { $0.cancel() }
    waiters.forEach { $0.resume(throwing: TransferError.disconnected) }
  }

  // MARK: Lines

  /// A line that nobody uses, or the next one the page opens.
  func line(timeout: TimeInterval) async throws -> PageLine {
    let id = UUID()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        lock.lock()
        while let line = idle.first {
          idle.removeFirst()
          if line.alive { lock.unlock(); return continuation.resume(returning: line) }
        }
        if closed || Task.isCancelled { lock.unlock(); return continuation.resume(throwing: TransferError.unreachable) }
        waiting[id] = continuation
        order.append(id)
        lock.unlock()
        queue.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.giveUp(id) }
      }
    } onCancel: { giveUp(id) }
  }

  private func giveUp(_ id: UUID) {
    let continuation = lock.withLock { () -> CheckedContinuation<PageLine, Error>? in
      order.removeAll { $0 == id }
      return waiting.removeValue(forKey: id)
    }
    continuation?.resume(throwing: TransferError.unreachable)
  }

  /// A line after its last use. Whole ones are kept for the next.
  func putBack(_ line: PageLine) {
    guard line.alive else { return }
    let continuation = lock.withLock { () -> CheckedContinuation<PageLine, Error>? in
      guard let id = order.first else { idle.append(line); return nil }
      order.removeFirst()
      return waiting.removeValue(forKey: id)
    }
    continuation?.resume(returning: line)
  }

  // MARK: HTTP, the little of it a browser needs here

  private func accept(_ connection: NWConnection) {
    let welcome = lock.withLock { () -> Bool in
      guard !closed, connections.count < Self.maxConnections else { return false }
      connections[ObjectIdentifier(connection)] = connection
      return true
    }
    guard welcome else { return connection.cancel() }
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      switch state {
      case .failed: connection?.cancel()
      case .cancelled:
        if let self, let connection { self.lock.withLock { _ = self.connections.removeValue(forKey: ObjectIdentifier(connection)) } }
      default: break
      }
    }
    connection.start(queue: queue)
    read(connection, Data())
  }

  private func read(_ connection: NWConnection, _ buffer: Data) {
    if let request = Request(buffer) {
      switch request {
      case .bad: return connection.cancel()
      case .whole(let method, let path, let body, let rest):
        if method == "GET" && path == "/line" { return begin(connection) }
        let status = route(method, path, body)
        let head = "HTTP/1.1 \(status)\r\n\(Self.cors)content-type: application/json\r\ncontent-length: 2\r\n\r\n{}"
        connection.send(content: Data(head.utf8), completion: .contentProcessed { [weak self] error in
          if error != nil { connection.cancel() } else { self?.read(connection, rest) }
        })
        return
      }
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, _, _ in
      guard let self, let data, !data.isEmpty else { return connection.cancel() }
      self.read(connection, buffer + data)
    }
  }

  private static let cors = "access-control-allow-origin: *\r\naccess-control-allow-methods: GET, POST\r\naccess-control-allow-headers: *\r\n"
    + "access-control-allow-private-network: true\r\naccess-control-max-age: 600\r\ncache-control: no-store\r\n"

  private func route(_ method: String, _ path: String, _ body: Data) -> String {
    if method == "OPTIONS" || (method == "GET" && path == "/hello") { return "200 OK" }
    if method == "POST", path.hasPrefix("/answer/"), let line = lock.withLock({ lines[String(path.dropFirst(8))] }) {
      return line.answered(body) ? "200 OK" : "400 Bad Request"
    }
    return "404 Not Found"
  }

  private func begin(_ connection: NWConnection) {
    let line = PageLine(connection, key) { [weak self] line in
      guard let self else { return }
      self.lock.withLock {
        self.lines[line.name] = nil
        self.connections[ObjectIdentifier(connection)] = nil
        self.idle.removeAll { $0 === line }
      }
    }
    lock.withLock { lines[line.name] = line }
    line.begin(head: "HTTP/1.1 200 OK\r\n\(Self.cors)content-type: application/octet-stream\r\nconnection: close\r\n\r\n")
    putBack(line)
  }

  enum Request {
    case whole(method: String, path: String, body: Data, rest: Data)
    case bad

    /// Nil while more of it has to come.
    init?(_ data: Data) {
      guard let split = data.range(of: Data("\r\n\r\n".utf8)) else {
        if data.count > 16 * 1024 { self = .bad; return }
        return nil
      }
      let lines = String(decoding: data[data.startIndex..<split.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
      let first = lines[0].split(separator: " ")
      var length = 0
      for line in lines.dropFirst() {
        let pair = line.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        if pair.count == 2, pair[0].lowercased() == "content-length" { length = Int(pair[1]) ?? -1 }
        if pair.count == 2, pair[0].lowercased() == "transfer-encoding" { length = -1 }
      }
      guard first.count == 3, length >= 0, length <= 1024 * 1024 else { self = .bad; return }
      guard data.distance(from: split.upperBound, to: data.endIndex) >= length else { return nil }
      let end = data.index(split.upperBound, offsetBy: length)
      self = .whole(method: String(first[0]), path: String(first[1]), body: Data(data[split.upperBound..<end]), rest: Data(data[end...]))
    }
  }

  /// This phone's addresses in the room: Wi-Fi, a cable, or its own hotspot.
  static func hosts() -> [String] {
    var found: [String] = []
    var list: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&list) == 0 else { return [] }
    defer { freeifaddrs(list) }
    var next = list
    while let entry = next {
      next = entry.pointee.ifa_next
      let name = String(cString: entry.pointee.ifa_name)
      guard name.hasPrefix("en") || name.hasPrefix("bridge"), let address = entry.pointee.ifa_addr,
            address.pointee.sa_family == UInt8(AF_INET), entry.pointee.ifa_flags & UInt32(IFF_UP) != 0 else { continue }
      var text = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      guard getnameinfo(address, socklen_t(address.pointee.sa_len), &text, socklen_t(text.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
      found.append(String(cString: text))
    }
    return Array(found.prefix(6))
  }
}

/// One line to the page. Used by one sender at a time, like a ComputerConnection.
final class PageLine: ComputerLine {
  private enum Frame: UInt8 { case ping = 0, ask, file, data, end }
  private static let maxInFlight = 4 * 1024 * 1024
  private static let pieceBytes = 512 * 1024

  let name: String
  private let connection: NWConnection
  private let key: SymmetricKey
  private let id: Data
  private let ended: (PageLine) -> Void

  /// Guards everything below. The counter and the send go under one lock: the page opens frames in order.
  private let gate = NSCondition()
  private var sent: UInt32 = 0
  private var heard: UInt32 = 0
  private var inFlight = 0
  private var failure: Error?
  private var answers: [HTTPAnswer] = []
  private var asking: CheckedContinuation<HTTPAnswer, Error>?

  init(_ connection: NWConnection, _ key: SymmetricKey, ended: @escaping (PageLine) -> Void) {
    self.connection = connection
    self.key = key
    self.ended = ended
    id = Data((0..<8).map { _ in UInt8.random(in: .min ... .max) })
    name = id.map { String(format: "%02x", $0) }.joined()
  }

  var alive: Bool { gate.lock(); defer { gate.unlock() }; return failure == nil }

  fileprivate func begin(head: String) {
    connection.stateUpdateHandler = { [connection, weak self] state in
      switch state {
      case .failed: connection.cancel(); self?.fail(TransferError.disconnected)
      case .cancelled: self?.fail(TransferError.disconnected)
      default: break
      }
    }
    connection.send(content: Data(head.utf8) + id, completion: .contentProcessed { _ in })
    listenForEnd()
  }

  /// The page says nothing here. What comes is its hanging up.
  private func listenForEnd() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [weak self] data, _, _, _ in
      if let data, !data.isEmpty { self?.listenForEnd() } else { self?.close() }
    }
  }

  func close() {
    fail(TransferError.disconnected)
    connection.cancel()
  }

  private func fail(_ error: Error) {
    gate.lock()
    let first = failure == nil
    if first { failure = error }
    let waiting = asking
    asking = nil
    gate.broadcast()
    gate.unlock()
    waiting?.resume(throwing: error)
    if first { ended(self) }
  }

  // MARK: Out

  private func nonce(_ counter: UInt32) throws -> AES.GCM.Nonce {
    try AES.GCM.Nonce(data: id + withUnsafeBytes(of: counter.bigEndian) { Data($0) })
  }

  private func write(_ frame: Frame, _ body: Data) throws {
    gate.lock()
    defer { gate.unlock() }
    // A ping comes on the network's own queue, which must never wait for the network.
    if frame == .ping && inFlight >= Self.maxInFlight { return }
    while inFlight >= Self.maxInFlight && failure == nil { gate.wait() }
    if let failure { throw failure }
    guard sent < 0x8000_0000 else { throw TransferError.disconnected }
    let box = try AES.GCM.seal(Data([frame.rawValue]) + body, using: key, nonce: nonce(sent))
    sent += 1
    var out = Data(capacity: 4 + box.ciphertext.count + 16)
    withUnsafeBytes(of: UInt32(box.ciphertext.count + 16).bigEndian) { out.append(contentsOf: $0) }
    out.append(box.ciphertext)
    out.append(box.tag)
    inFlight += out.count
    let size = out.count
    connection.send(content: out, completion: .contentProcessed { [weak self] error in
      guard let self else { return }
      self.gate.lock()
      self.inFlight -= size
      self.gate.signal()
      self.gate.unlock()
      if error != nil { self.close() }
    })
  }

  fileprivate func ping() { try? write(.ping, Data()) }

  func json(_ path: String, token: String, _ body: [String: Any]) async throws -> [String: Any] {
    try write(.ask, JSONSerialization.data(withJSONObject: ["path": path, "body": body]))
    let answer = try await readAnswer()
    let value = (try? JSONSerialization.jsonObject(with: answer.body)) as? [String: Any] ?? [:]
    guard answer.status == 200 else {
      throw TransferError.refused(status: answer.status, code: value["error"] as? String ?? "failed")
    }
    return value
  }

  func beginFile(token: String, meta: [String: Any]) throws { try write(.file, JSONSerialization.data(withJSONObject: meta)) }

  func sendChunk(_ data: Data) throws {
    var at = data.startIndex
    while at < data.endIndex {
      let end = min(data.index(at, offsetBy: Self.pieceBytes, limitedBy: data.endIndex) ?? data.endIndex, data.endIndex)
      try write(.data, data[at..<end])
      at = end
    }
  }

  func endFile() throws { try write(.end, Data()) }

  // MARK: In

  /// False when it does not open: not from our page, or not in its turn.
  fileprivate func answered(_ sealed: Data) -> Bool {
    gate.lock()
    guard failure == nil, sealed.count > 16,
          let box = try? AES.GCM.SealedBox(nonce: nonce(0x8000_0000 + heard), ciphertext: sealed.dropLast(16), tag: sealed.suffix(16)),
          let plain = try? AES.GCM.open(box, using: key),
          let value = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any],
          let status = value["status"] as? Int, let body = try? JSONSerialization.data(withJSONObject: value["body"] ?? [:])
    else { gate.unlock(); return false }
    heard += 1
    let answer = HTTPAnswer(status: status, body: body, keepOpen: true)
    let waiting = asking
    asking = nil
    if waiting == nil { answers.append(answer) }
    gate.unlock()
    waiting?.resume(returning: answer)
    return true
  }

  func readAnswer() async throws -> HTTPAnswer {
    try await withCheckedThrowingContinuation { continuation in
      gate.lock()
      if !answers.isEmpty {
        let answer = answers.removeFirst()
        gate.unlock()
        return continuation.resume(returning: answer)
      }
      if let failure { gate.unlock(); return continuation.resume(throwing: failure) }
      asking = continuation
      gate.unlock()
    }
  }

  func readAnswerStoppingBody() async throws -> HTTPAnswer {
    let answer = try await readAnswer()
    if answer.status != 200 {
      let code = ((try? JSONSerialization.jsonObject(with: answer.body)) as? [String: Any])?["error"] as? String
      fail(TransferError.refused(status: answer.status, code: code ?? "failed"))
    }
    return answer
  }
}
