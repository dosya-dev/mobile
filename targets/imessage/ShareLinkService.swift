import Foundation

struct CreatedShareLink: Decodable {
  struct Link: Decodable {
    let token: String
    let url: String?
    /// Unix seconds; null = never. What the server actually set: a Free plan
    /// link is clamped to 7 days whatever was asked for.
    let expires_at: Double?
  }
  let link: Link
}

/// Link options picked under "Options"; nil fields mean "the workspace default"
/// (no expiry sent) and "no password".
struct LinkOptions: Equatable {
  var password: String = ""
  /// nil = workspace default, 0 = never (the API's own spelling).
  var expiresInDays: Int?

  /// The app's own presets (src/share/expiry.ts), less 1 hour and custom.
  static let expiryChoices: [Int?] = [nil, 1, 7, 30, 90, 0]
}

struct SentLink: Equatable {
  let url: URL
  let expiresAt: Date?
}

enum ShareLinkService {
  /// POST /api/files/{id}/share. With no expiry in the body the API applies
  /// the workspace's default; a Free plan link is clamped to 7 days there.
  static func create(fileId: String, options: LinkOptions) async throws -> SentLink {
    var body: [String: Any] = [:]
    let password = options.password.trimmingCharacters(in: .whitespaces)
    // A blank password must not reach the API: it would mark the link
    // protected while opening for anyone.
    if !password.isEmpty { body["password"] = password }
    if let days = options.expiresInDays { body["expires_in_days"] = days }
    let data = try await APIClient.shared.send("POST", "/api/files/\(fileId)/share", json: body)
    let link = try JSONDecoder().decode(CreatedShareLink.self, from: data).link
    let expiresAt = link.expires_at.map { Date(timeIntervalSince1970: $0) }
    if let url = link.url.flatMap(URL.init(string:)) { return SentLink(url: url, expiresAt: expiresAt) }
    guard let url = URL(string: "https://dosya.dev/s/\(link.token)") else { throw DosyaAPIFailure.unreachable }
    return SentLink(url: url, expiresAt: expiresAt)
  }
}
