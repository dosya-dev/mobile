import CryptoKit
import Foundation
import Network
import Security

/// The computer as the QR code described it.
struct ComputerTarget {
  let hosts: [String]
  let port: UInt16
  /// SHA-256 of the one certificate this computer has.
  let fingerprint: Data
  let token: String
}

enum TransferError: Error {
  /// No answer at any address: another network, asleep, screen closed, or
  /// the Local Network permission is off (iOS does not say which).
  case unreachable
  /// The connection was there and broke.
  case disconnected
  /// The computer answered no.
  case refused(status: Int, code: String)
  /// The photo could not be read from the library.
  case unreadable
  case cancelled
}

struct HTTPAnswer { let status: Int; let body: Data; let keepOpen: Bool }

/// What a TransferRun needs of the way to the computer: the desktop app's
/// (ComputerConnection) or that of a page in its browser (PageLine).
protocol ComputerLine: AnyObject {
  func json(_ path: String, token: String, _ body: [String: Any]) async throws -> [String: Any]
  func beginFile(token: String, meta: [String: Any]) throws
  func sendChunk(_ data: Data) throws
  func endFile() throws
  func readAnswerStoppingBody() async throws -> HTTPAnswer
  func close()
}

/// One HTTPS connection to the computer, over Network.framework.
///
/// Not URLSession, because the body here is a photo coming out of the library
/// piece by piece: URLSession wants a file, and a file means a second copy of
/// every video on a phone that is often full. The HTTP used is the small part
/// our own receiver speaks: chunked bodies out, Content-Length answers in.
final class ComputerConnection: ComputerLine {
  private let connection: NWConnection
  private let queue: DispatchQueue
  private var buffer = Data()

  /// Bytes handed to the network and not yet taken by it.
  private let gate = NSCondition()
  private var inFlight = 0
  private var failure: Error?
  private static let maxInFlight = 4 * 1024 * 1024

  private init(_ connection: NWConnection, _ queue: DispatchQueue) {
    self.connection = connection
    self.queue = queue
  }

  // MARK: Opening

  /// Tries every address the computer offered at once and keeps the first.
  static func open(_ target: ComputerTarget, timeout: TimeInterval) async throws -> ComputerConnection {
    try await withThrowingTaskGroup(of: ComputerConnection?.self) { group in
      for host in target.hosts {
        group.addTask { try? await open(host: host, target, timeout: timeout) }
      }
      var winner: ComputerConnection?
      for try await candidate in group {
        guard let candidate else { continue }
        if winner == nil { winner = candidate; group.cancelAll() } else { candidate.close() }
      }
      if let winner { return winner }
      try Task.checkCancellation()
      throw TransferError.unreachable
    }
  }

  private static func open(host: String, _ target: ComputerTarget, timeout: TimeInterval) async throws -> ComputerConnection {
    let queue = DispatchQueue(label: "dev.dosya.computer-transfer.connection", qos: .userInitiated)
    let tls = NWProtocolTLS.Options()
    sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
    // The only check there is, and the only one that is needed: this is the
    // certificate from the QR code, byte for byte.
    sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, secTrust, complete in
      let trust = sec_trust_copy_ref(secTrust).takeRetainedValue()
      let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
      complete(leaf.map { Data(SHA256.hash(data: SecCertificateCopyData($0) as Data)) == target.fingerprint } ?? false)
    }, queue)
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.enableKeepalive = true
    tcp.keepaliveIdle = 10
    tcp.keepaliveInterval = 5
    tcp.keepaliveCount = 4
    let parameters = NWParameters(tls: tls, tcp: tcp)
    parameters.prohibitedInterfaceTypes = [.cellular]

    let connection = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: target.port)!, using: parameters)
    let once = Once()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<ComputerConnection, Error>) in
        let settle: (Result<ComputerConnection, Error>) -> Void = { result in
          guard once.first() else { return }
          if case .failure = result { connection.cancel() }
          continuation.resume(with: result)
        }
        connection.stateUpdateHandler = { state in
          switch state {
          case .ready:
            let ready = ComputerConnection(connection, queue)
            connection.stateUpdateHandler = { [weak ready] state in
              switch state {
              case .failed, .cancelled: ready?.fail(TransferError.disconnected)
              default: break
              }
            }
            settle(.success(ready))
          case .failed, .cancelled: settle(.failure(TransferError.unreachable))
          // `.waiting` includes the Local Network question being on screen:
          // the connection goes on by itself once it is answered with yes.
          default: break
          }
        }
        queue.asyncAfter(deadline: .now() + timeout) { settle(.failure(TransferError.unreachable)) }
        connection.start(queue: queue)
      }
    } onCancel: { connection.cancel() }
  }

  func close() {
    fail(TransferError.disconnected)
    connection.cancel()
  }

  // MARK: Requests

  func json(_ path: String, token: String, _ body: [String: Any]) async throws -> [String: Any] {
    let payload = try JSONSerialization.data(withJSONObject: body)
    var head = "POST \(path) HTTP/1.1\r\nhost: computer\r\nauthorization: Bearer \(token)\r\n"
    head += "content-type: application/json\r\ncontent-length: \(payload.count)\r\n\r\n"
    try write(Data(head.utf8) + payload)
    let answer = try await readAnswer()
    let value = (try? JSONSerialization.jsonObject(with: answer.body)) as? [String: Any] ?? [:]
    guard answer.status == 200 else {
      throw TransferError.refused(status: answer.status, code: value["error"] as? String ?? "failed")
    }
    return value
  }

  func beginFile(token: String, meta: [String: Any]) throws {
    let encoded = try JSONSerialization.data(withJSONObject: meta).base64EncodedString()
    try write(Data(("PUT /v1/file HTTP/1.1\r\nhost: computer\r\nauthorization: Bearer \(token)\r\n"
      + "x-dosya-file: \(encoded)\r\ntransfer-encoding: chunked\r\n\r\n").utf8))
  }

  /// Blocks while the network is behind. Called on the photo library's own
  /// queue, so blocking is what keeps a 4 GB video out of memory.
  func sendChunk(_ data: Data) throws {
    guard !data.isEmpty else { return }
    var framed = Data(capacity: data.count + 16)
    framed.append(Data((String(data.count, radix: 16) + "\r\n").utf8))
    framed.append(data)
    framed.append(contentsOf: [13, 10])
    try write(framed)
  }

  func endFile() throws { try write(Data("0\r\n\r\n".utf8)) }

  private func write(_ data: Data) throws {
    gate.lock()
    while inFlight >= Self.maxInFlight && failure == nil { gate.wait() }
    if let failure { gate.unlock(); throw failure }
    inFlight += data.count
    gate.unlock()
    connection.send(content: data, completion: .contentProcessed { [weak self] error in
      guard let self else { return }
      if error != nil { self.fail(TransferError.disconnected) }
      self.gate.lock()
      self.inFlight -= data.count
      self.gate.signal()
      self.gate.unlock()
    })
  }

  private func fail(_ error: Error) {
    gate.lock()
    if failure == nil { failure = error }
    gate.broadcast()
    gate.unlock()
  }

  // MARK: Answers

  /// The answer to a file. A "no" may come before the file is through, and
  /// then whoever is still sending it gets that as the reason to stop.
  func readAnswerStoppingBody() async throws -> HTTPAnswer {
    let answer = try await readAnswer()
    if answer.status != 200 {
      let code = ((try? JSONSerialization.jsonObject(with: answer.body)) as? [String: Any])?["error"] as? String
      fail(TransferError.refused(status: answer.status, code: code ?? "failed"))
    }
    return answer
  }

  func readAnswer() async throws -> HTTPAnswer {
    let end = Data("\r\n\r\n".utf8)
    while true {
      if let split = buffer.range(of: end) {
        let lines = String(decoding: buffer[buffer.startIndex..<split.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let status = lines.first?.split(separator: " ").dropFirst().first.flatMap { Int($0) } ?? 0
        var length = 0
        var keepOpen = true
        for line in lines.dropFirst() {
          let pair = line.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
          guard pair.count == 2 else { continue }
          if pair[0].lowercased() == "content-length" { length = Int(pair[1]) ?? 0 }
          if pair[0].lowercased() == "connection" && pair[1].lowercased() == "close" { keepOpen = false }
        }
        guard status > 0, length >= 0, length <= 4 * 1024 * 1024 else { throw TransferError.disconnected }
        while buffer.distance(from: split.upperBound, to: buffer.endIndex) < length { try await receive() }
        let last = buffer.index(split.upperBound, offsetBy: length)
        let body = Data(buffer[split.upperBound..<last])
        buffer = Data(buffer[last...])
        return HTTPAnswer(status: status, body: body, keepOpen: keepOpen)
      }
      guard buffer.count < 64 * 1024 else { throw TransferError.disconnected }
      try await receive()
    }
  }

  private func receive() async throws {
    let piece: Data = try await withCheckedThrowingContinuation { continuation in
      connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { data, _, _, error in
        if let data, !data.isEmpty { continuation.resume(returning: data) }
        else { _ = error; continuation.resume(throwing: TransferError.disconnected) }
      }
    }
    buffer.append(piece)
  }
}

/// True for the first caller only.
final class Once {
  private let lock = NSLock()
  private var used = false
  func first() -> Bool {
    lock.lock(); defer { lock.unlock() }
    if used { return false }
    used = true
    return true
  }
}
