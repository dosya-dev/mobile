import Foundation

/// Failures that are not an HTTP answer from the API. Each extension maps these
/// onto its own UI (the Files target onto File Provider errors).
enum DosyaAPIFailure: Error, LocalizedError {
  /// No linked session, or the server rejected its refresh.
  case notSignedIn
  /// No network, a timeout, or a status the client cannot act on.
  case unreachable
  /// A presigned download answered 404.
  case notFound

  /// In the device language: each extension that links this file carries the
  /// three sentences in its String Catalog (_ui/ and files-provider/).
  var errorDescription: String? {
    switch self {
    case .notSignedIn: return String(localized: "Open the dosya.dev app to sign in.")
    case .unreachable: return String(localized: "dosya.dev is unreachable.")
    case .notFound: return String(localized: "That file no longer exists.")
    }
  }
}

/// A refused API call, with the server's own message.
struct APIError: Error, LocalizedError {
  let method: String
  let status: Int
  let message: String
  let code: String?
  let currentVersion: Int?

  var errorDescription: String? { message }

  /// The server's "that name is taken" answers: a same-name 409 on create,
  /// rename or upload completion, or version_conflict from upload init.
  var isNameCollision: Bool {
    status == 409 && (code == "version_conflict" || message.localizedCaseInsensitiveContains("already exists"))
  }
}

/// Talks to the dosya.dev API with the extension's linked session. Refreshes
/// that session on a 401 (single-flight, and re-reading the keychain first in
/// case the app replaced it), and retries the failed call once.
actor APIClient {
  static let shared = APIClient()

  private var session: LinkedSession?
  private var refreshing: Task<Void, Error>?
  private let urlSession: URLSession
  private var workspaceCache: (at: Date, list: [WorkspaceDTO])?
  /// Server clock minus device clock, from the last response's Date header.
  /// Change polls ask for rows updated after a SERVER timestamp, so a phone
  /// whose clock is off by more than the poll overlap would otherwise miss them.
  private var clockOffset: TimeInterval = 0

  init() {
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 60
    config.waitsForConnectivity = false
    // API answers are per-user JSON read once: caching them only wrote every
    // response (file names included) to a SQLite file on disk, thousands a
    // minute during a big poll. File downloads gain nothing from it either:
    // iOS keeps the file it asked for.
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    urlSession = URLSession(configuration: config)
  }

  // MARK: Session

  private func currentSession() throws -> LinkedSession {
    if let session { return session }
    guard let stored = SessionKeychain.load() else { throw notSignedIn() }
    session = stored
    return stored
  }

  private func notSignedIn() -> Error { DosyaAPIFailure.notSignedIn }

  private func refresh(after failedAccess: String) async throws {
    if let running = refreshing {
      try await running.value
      return
    }
    let task = Task { try await self.performRefresh(after: failedAccess) }
    refreshing = task
    defer { refreshing = nil }
    try await task.value
  }

  /// Under RefreshLock: another extension process may be refreshing this same
  /// session, and the keychain read below must see what it saved.
  private func performRefresh(after failedAccess: String) async throws {
    try await RefreshLock.withLock { try await self.performRefreshLocked(after: failedAccess) }
  }

  private func performRefreshLocked(after failedAccess: String) async throws {
    let current: LinkedSession
    switch RefreshPolicy.before(disk: SessionKeychain.load(), failedAccess: failedAccess) {
    case .signedOut:
      session = nil
      throw notSignedIn()
    case .adopt(let disk):
      session = disk
      return
    case .refresh(let disk):
      current = disk
    }
    for attempt in 0..<2 {
      var request = URLRequest(url: try url(current, "/api/auth/mobile/refresh", query: [:]))
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: ["refresh_token": current.refresh])
      let (data, response) = try await urlSession.data(for: request)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      switch status {
      case 200..<300:
        let tokens = try JSONDecoder().decode(TokenResponse.self, from: data)
        let next = LinkedSession(access: tokens.access_token, refresh: tokens.refresh_token,
                                 apiBaseUrl: current.apiBaseUrl, userId: current.userId)
        try apply(RefreshPolicy.afterSuccess(diskNow: SessionKeychain.load(), used: current, next: next))
        return
      case 401:
        // Rejected. Unless the app replaced the session meanwhile, it is dead:
        // clear it so the app mints a new one the next time it opens.
        try apply(RefreshPolicy.afterRejected(diskNow: SessionKeychain.load(), used: current))
        return
      case 503 where attempt == 0:
        // The server is finishing a concurrent rotation of this same token.
        try await Task.sleep(nanoseconds: 2_000_000_000)
      default:
        throw DosyaAPIFailure.unreachable
      }
    }
    throw DosyaAPIFailure.unreachable
  }

  private func apply(_ after: RefreshPolicy.After) throws {
    switch after {
    case .save(let next):
      SessionKeychain.save(next)
      session = next
    case .adopt(let disk):
      session = disk
    case .signedOut:
      SessionKeychain.clear()
      session = nil
      throw notSignedIn()
    }
  }

  // MARK: Requests

  private func url(_ session: LinkedSession, _ path: String, query: [String: String?]) throws -> URL {
    let absolute = path.hasPrefix("http") ? path : session.apiBaseUrl + path
    guard var components = URLComponents(string: absolute) else { throw DosyaAPIFailure.unreachable }
    let items = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }
    if !items.isEmpty { components.queryItems = (components.queryItems ?? []) + items.sorted { $0.name < $1.name } }
    guard let url = components.url else { throw DosyaAPIFailure.unreachable }
    return url
  }

  /// One authenticated call. `upload` sends a file from disk as the body without
  /// loading it into memory - the extension runs under a tight memory limit.
  func send(
    _ method: String,
    _ path: String,
    query: [String: String?] = [:],
    json: [String: Any]? = nil,
    body: Data? = nil,
    upload: URL? = nil,
    contentType: String? = nil,
    progress: ((Double) -> Void)? = nil
  ) async throws -> Data {
    var retried = false
    while true {
      let current = try currentSession()
      var request = URLRequest(url: try url(current, path, query: query))
      request.httpMethod = method
      request.setValue("Bearer \(current.access)", forHTTPHeaderField: "Authorization")
      if let json {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: json)
      } else if let contentType {
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
      }

      let data: Data
      let response: URLResponse
      do {
        if let upload {
          let delegate = progress.map(UploadProgressDelegate.init)
          (data, response) = try await urlSession.upload(for: request, fromFile: upload, delegate: delegate)
        } else if let body {
          (data, response) = try await urlSession.upload(for: request, from: body)
        } else {
          (data, response) = try await urlSession.data(for: request)
        }
      } catch let error as URLError where error.code == .cancelled {
        throw CancellationError()
      } catch is URLError {
        throw DosyaAPIFailure.unreachable
      }

      let http = response as? HTTPURLResponse
      let status = http?.statusCode ?? 0
      noteServerDate(http)
      switch RefreshPolicy.response(status: status, alreadyRetried: retried) {
      case .ok:
        return data
      case .refreshAndRetry:
        retried = true
        try await refresh(after: current.access)
        continue
      case .signedOut:
        throw notSignedIn()
      case .failed:
        break
      }
      let parsed = try? JSONDecoder().decode(ErrorBody.self, from: data)
      throw APIError(method: method, status: status, message: parsed?.error ?? "Request failed (\(status))",
                     code: parsed?.error_code ?? parsed?.error, currentVersion: parsed?.current_version)
    }
  }

  private func noteServerDate(_ response: HTTPURLResponse?) {
    guard let header = response?.value(forHTTPHeaderField: "Date") else { return }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "GMT")
    formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
    if let date = formatter.date(from: header) { clockOffset = date.timeIntervalSinceNow }
  }

  /// Now, on the server's clock (to the second).
  func serverNow() -> TimeInterval {
    Date().timeIntervalSince1970 + clockOffset
  }

  func get<T: Decodable>(_ type: T.Type, _ path: String, query: [String: String?] = [:]) async throws -> T {
    let data = try await send("GET", path, query: query)
    return try JSONDecoder().decode(T.self, from: data)
  }

  /// Presigned URLs carry their own authorization: fetched without the bearer.
  func download(_ remote: URL, to destination: URL) async throws {
    let (temp, response) = try await urlSession.download(from: remote)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else {
      try? FileManager.default.removeItem(at: temp)
      throw status == 404 ? DosyaAPIFailure.notFound : DosyaAPIFailure.unreachable
    }
    try? FileManager.default.removeItem(at: destination)
    try FileManager.default.moveItem(at: temp, to: destination)
  }

  // MARK: Workspaces

  /// Workspaces the extensions show: every membership except Vault ones.
  /// Cached briefly because item lookups for workspace roots are frequent.
  func workspaces(fresh: Bool = false) async throws -> [WorkspaceDTO] {
    if !fresh, let cache = workspaceCache, Date().timeIntervalSince(cache.at) < 60 { return cache.list }
    let visible = try await get(WorkspacesResponse.self, "/api/workspaces").workspaces
      .filter { ($0.e2ee_mode ?? 0) == 0 }
    // Workspaces are siblings in one folder, and iOS cannot hold two siblings
    // with the same name - it would rename one locally and ask to rename it on
    // the server, which workspaces refuse, forever. Disambiguate here instead.
    var counts: [String: Int] = [:]
    for ws in visible { counts[ws.name.lowercased(), default: 0] += 1 }
    let list = visible.map { ws -> WorkspaceDTO in
      guard counts[ws.name.lowercased(), default: 0] > 1 else { return ws }
      let suffix = ws.slug.map { $0.isEmpty ? String(ws.id.prefix(6)) : $0 } ?? String(ws.id.prefix(6))
      return WorkspaceDTO(id: ws.id, name: "\(ws.name) (\(suffix))", slug: ws.slug, e2ee_mode: ws.e2ee_mode, created_at: ws.created_at)
    }
    workspaceCache = (Date(), list)
    return list
  }
}

/// Reports the bytes sent by one upload task as 0...1.
private final class UploadProgressDelegate: NSObject, URLSessionTaskDelegate {
  private let report: (Double) -> Void

  init(_ report: @escaping (Double) -> Void) { self.report = report }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                  totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    guard totalBytesExpectedToSend > 0 else { return }
    report(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
  }
}
