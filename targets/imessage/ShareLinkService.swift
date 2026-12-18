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

  /// The API clamps a Free creator's links to 7 days without refusing
  /// (FREE_SHARE_LINK_MAX_EXPIRY_DAYS). Same constant as the app's
  /// FREE_MAX_EXPIRY_DAYS in src/share/expiry.ts.
  static let freeMaxExpiryDays = 7

  /// The server's floor for a link password (lib/share/create.ts).
  static let minPasswordLength = 8

  /// True when a Free creator cannot have `days`: Never, and anything longer
  /// than the cap. The app's isExpiryLockedOnFree. nil (the workspace default)
  /// stays open: the server clamps it to the cap.
  static func isLockedOnFree(_ days: Int?) -> Bool {
    guard let days else { return false }
    return days == 0 || days > freeMaxExpiryDays
  }

  /// What the picker offers. `isFreePlan` nil means the plan is not known
  /// yet (or /api/me failed): every choice, as before, and the server clamps.
  static func expiryChoices(isFreePlan: Bool?) -> [Int?] {
    isFreePlan == true ? expiryChoices.filter { !isLockedOnFree($0) } : expiryChoices
  }

  /// A Free plan learned after a longer choice was made: back to the default,
  /// as the app's share sheet falls back to its default chip.
  mutating func applyPlan(isFreePlan: Bool?) {
    if isFreePlan == true && Self.isLockedOnFree(expiresInDays) { expiresInDays = nil }
  }

  /// A password the server would refuse with "Password must be at least 8
  /// characters". Counted as the server counts (validation-policy
  /// visiblePasswordLength): invisible characters dropped, then trimmed, in
  /// UTF-16 units. A blank password is no password, so never too short.
  var passwordTooShort: Bool {
    let visible = String(String.UnicodeScalarView(password.unicodeScalars.filter {
      !CharacterSet.controlCharacters.contains($0)
    })).trimmingCharacters(in: .whitespacesAndNewlines)
    return !visible.isEmpty && visible.utf16.count < Self.minPasswordLength
  }
}

/// GET /api/me, only for the plan: the app's share sheet reads the same field
/// (useIsFreePlan, `plan.id == "free"`).
struct MeResponse: Decodable {
  struct User: Decodable {
    struct Plan: Decodable { let id: String }
    let plan: Plan?
  }
  let user: User

  var isFreePlan: Bool? { user.plan.map { $0.id == "free" } }
}

struct SentLink: Equatable {
  let url: URL
  let expiresAt: Date?
}

enum ShareLinkService {
  /// Whether the signed-in account is on the Free plan; nil when /api/me
  /// cannot say (offline, old server), so the picker keeps every choice.
  static func isFreePlan() async -> Bool? {
    try? await APIClient.shared.get(MeResponse.self, "/api/me").isFreePlan
  }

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
