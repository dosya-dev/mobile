import Foundation

/// Retries one request of a long upload when the failure is transient, so a
/// single dropped part does not fail (and restart) a multi-gigabyte upload.
enum Retry {
  /// A network failure, a rate limit or a server error: worth another try.
  static func isTransient(_ error: Error) -> Bool {
    if let failure = error as? DosyaAPIFailure { return failure == .unreachable }
    if let api = error as? APIError { return api.status == 429 || api.status >= 500 }
    return false
  }

  /// Runs `op` up to `attempts` times, sleeping 1 s, 2 s, 4 s... between tries.
  static func run<T>(attempts: Int = 3,
                     sleep: (Int) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0) * 1_000_000_000) },
                     _ op: () async throws -> T) async throws -> T {
    var attempt = 1
    while true {
      do {
        return try await op()
      } catch {
        guard attempt < attempts, isTransient(error) else { throw error }
        try await sleep(1 << (attempt - 1))
        attempt += 1
      }
    }
  }
}
