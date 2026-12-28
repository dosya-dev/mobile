import Foundation

/// The file the photo library's upload extension reads its token and rules
/// from (UploadCredentials in targets/photos-upload): it runs in a process of
/// its own and cannot read the app's keychain.
enum HostCredentialsFile {
  /// `HOST_CREDENTIALS_FILE` in index.ts.
  static let relativePath = "Library/backup/hostCredentials.json"

  struct Contents {
    var token: String
    var workspaceId: String
    var baseUrl: String
    var maxBytes: Double
    var wifiOnly: Bool
    var folderPath: String?
    var tokenExpiresAt: Double?
  }

  static func write(_ contents: Contents, container: URL) throws {
    var json: [String: Any] = [
      "token": contents.token, "workspaceId": contents.workspaceId, "baseUrl": contents.baseUrl,
      "maxBytes": Int64(contents.maxBytes), "wifiOnly": contents.wifiOnly,
    ]
    if let folderPath = contents.folderPath { json["folderPath"] = folderPath }
    if let expires = contents.tokenExpiresAt { json["tokenExpiresAt"] = Int64(expires) }
    let data = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
    var url = container.appendingPathComponent(relativePath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    // Readable while the phone is locked, which is when uploads run.
    try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    // The token is this phone's: it does not go into its backup. Set every
    // time, an atomic write makes a new file.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? url.setResourceValues(values)
  }

  /// Nothing to do without a file. Throws when it is still there.
  static func clear(container: URL) throws {
    let url = container.appendingPathComponent(relativePath)
    do {
      try FileManager.default.removeItem(at: url)
    } catch CocoaError.fileNoSuchFile {
      return
    }
  }
}
