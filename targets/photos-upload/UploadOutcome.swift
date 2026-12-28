import Foundation

/// How a finished job ended, read from the little the system passes on: never
/// a status or a body, and before iOS 26.4 not even the headers or the error.
enum UploadOutcome: Equatable {
  case uploaded(fileId: String?, fingerprint: String?)
  /// The server takes nothing more from this token or this workspace.
  case stop(reason: String)
  /// The server takes nothing from anyone for a while.
  case pause(reason: String, forMs: Int64)
  /// The connection or the server failed, not the file. Worth one more try,
  /// then a wait of `holdMs`.
  case transient(reason: String, holdMs: Int64?)
  /// Refused, or failed for a reason we cannot see. The app sends it, and
  /// finds out.
  case handBack
  /// Failed, and nothing says why. Worth one more try before `handBack`.
  case unknown

  static let network = UploadOutcome.transient(reason: "transport", holdMs: nil)
  static let hostToken = "host_token"
  static let hostDisabled = "host_disabled"

  /// Storage is full: ask again after this long rather than with every file.
  static let quotaPauseMs: Int64 = 6 * 60 * 60 * 1000
  /// `WRITES_PAUSED_DEFAULT_RETRY_S` in src/backup/directApi.ts.
  static let defaultPauseMs: Int64 = 60 * 1000
  /// `SERVER_ERROR_HOLD_MS` in src/backup/transport/outcomes.ts.
  static let serverErrorHoldMs: Int64 = 15 * 60 * 1000

  /// `headers` have lower-case names. Nil headers and error: not known.
  static func read(succeeded: Bool, headers: [String: String]?, error: NSError?) -> UploadOutcome {
    let code = headers?["x-dosya-code"]?.lowercased()
    // The file id is the server's word that it stored the file. The system
    // has been seen to call such an answer a failure.
    if succeeded || (code == nil && headers?["x-dosya-file-id"]?.isEmpty == false) {
      return .uploaded(fileId: value(headers, "x-dosya-file-id"), fingerprint: value(headers, "x-dosya-fingerprint"))
    }
    if let code {
      switch code {
      case hostToken, hostDisabled: return .stop(reason: code)
      case "quota": return .pause(reason: "storage_limit", forMs: quotaPauseMs)
      case "writes_paused": return .pause(reason: code, forMs: retryAfterMs(headers) ?? defaultPauseMs)
      case "busy": return .transient(reason: code, holdMs: retryAfterMs(headers) ?? defaultPauseMs)
      case "server_error": return .transient(reason: code, holdMs: serverErrorHoldMs)
      case "not_pending": return .unknown
      default: return .handBack
      }
    }
    if let error, error.domain == NSURLErrorDomain {
      if error.code == NSURLErrorUserAuthenticationRequired { return .stop(reason: hostToken) }
      if networkErrors.contains(error.code) { return .network }
    }
    return .unknown
  }

  private static func value(_ headers: [String: String]?, _ name: String) -> String? {
    guard let v = headers?[name], !v.isEmpty else { return nil }
    return v
  }

  private static func retryAfterMs(_ headers: [String: String]?) -> Int64? {
    guard let s = headers?["retry-after"].flatMap({ Int64($0) }), s > 0, s <= 86_400 else { return nil }
    return s * 1000
  }

  private static let networkErrors: Set<Int> = [
    NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost,
    NSURLErrorDNSLookupFailed, NSURLErrorNotConnectedToInternet, NSURLErrorInternationalRoamingOff,
    NSURLErrorCallIsActive, NSURLErrorDataNotAllowed, NSURLErrorSecureConnectionFailed, NSURLErrorCancelled,
    NSURLErrorBackgroundSessionWasDisconnected,
  ]
}
