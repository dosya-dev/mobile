import Foundation

/// What the app leaves for the extension in the shared container
/// (HostCredentialsFile in modules/dosya-background-upload writes it).
struct UploadCredentials: Equatable {
  static let relativePath = "Library/backup/hostCredentials.json"
  /// Info.plist names the same address (`BackgroundUploadURLBase`). The token
  /// is never sent to another one, whatever the file says.
  static let allowedBaseUrl = "https://api.dosya.dev"

  let token: String
  let workspaceId: String
  let baseUrl: String
  /// The server's limit or the user's own, whichever is smaller.
  let maxBytes: Int64
  let wifiOnly: Bool
  let folderPath: String?
  /// Epoch ms, nil when unknown.
  let tokenExpiresAt: Int64?
  /// When the app last wrote the file (epoch ms). A stop recorded before this
  /// no longer counts.
  let writtenAt: Int64

  /// Nil without a file, and for one this version cannot read.
  static func load(container: URL) -> UploadCredentials? {
    let url = container.appendingPathComponent(relativePath)
    guard let data = try? Data(contentsOf: url) else { return nil }
    let modified = (try? FileManager.default.attributesOfItem(atPath: url.path)[.modificationDate] as? Date) ?? nil
    return parse(data, writtenAt: Int64((modified?.timeIntervalSince1970 ?? 0) * 1000))
  }

  static func parse(_ data: Data, writtenAt: Int64) -> UploadCredentials? {
    guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let token = json["token"] as? String, !token.isEmpty,
      let workspaceId = json["workspaceId"] as? String, !workspaceId.isEmpty,
      let baseUrl = json["baseUrl"] as? String, baseUrl == allowedBaseUrl,
      let maxBytes = (json["maxBytes"] as? NSNumber)?.int64Value, maxBytes > 0,
      let wifiOnly = json["wifiOnly"] as? Bool
    else { return nil }
    let folder = (json["folderPath"] as? String)?.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    return UploadCredentials(
      token: token, workspaceId: workspaceId, baseUrl: baseUrl, maxBytes: maxBytes, wifiOnly: wifiOnly,
      folderPath: folder?.isEmpty == false ? folder : nil,
      tokenExpiresAt: (json["tokenExpiresAt"] as? NSNumber)?.int64Value, writtenAt: writtenAt)
  }
}
