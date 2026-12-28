import Foundation
import UniformTypeIdentifiers

/// The parts of an asset we upload, in the words of `X-Dosya-Resource`.
enum UploadResourceKind: String {
  case photo
  case video
  case fullSizePhoto = "full_size_photo"
  case fullSizeVideo = "full_size_video"
  case pairedVideo = "paired_video"
  case fullSizePairedVideo = "full_size_paired_video"

  var isPhoto: Bool { self == .photo || self == .fullSizePhoto }
}

/// The ledger's key. `localId` is the row's own id, with the `#video` ending
/// for the motion half of a Live Photo.
struct LedgerKey: Hashable {
  /// `livePhotoLedgerId` in src/backup/livePhoto.ts.
  static let pairSuffix = "#video"

  let workspaceId: String
  let localId: String

  var isPair: Bool { localId.hasSuffix(LedgerKey.pairSuffix) }
  /// The photo library's identifier.
  var assetId: String { isPair ? String(localId.dropLast(LedgerKey.pairSuffix.count)) : localId }
  var pair: LedgerKey { LedgerKey(workspaceId: workspaceId, localId: assetId + LedgerKey.pairSuffix) }
}

/// Builds the request the system sends, one per resource. The body is not
/// ours to set: the system supplies the bytes.
enum UploadRequest {
  static let path = "/api/backup/host/upload"

  static func make(
    credentials: UploadCredentials, key: LedgerKey, kind: UploadResourceKind, filename: String,
    contentType: String, createdAt: Int64, calendar: Calendar = localCalendar
  ) -> URLRequest? {
    guard let url = URL(string: credentials.baseUrl + path) else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    authorize(&request, credentials)
    request.setValue(contentType, forHTTPHeaderField: "Content-Type")
    request.setValue(key.workspaceId, forHTTPHeaderField: "X-Dosya-Workspace")
    request.setValue(key.assetId, forHTTPHeaderField: "X-Dosya-Local-Id")
    request.setValue(key.localId, forHTTPHeaderField: "X-Dosya-Ledger-Row")
    request.setValue(kind.rawValue, forHTTPHeaderField: "X-Dosya-Resource")
    request.setValue(headerText(filename), forHTTPHeaderField: "X-Dosya-Name")
    // Before iOS 27 nobody here knows how big the file is, and the limit can
    // be the user's own: the server has to compare.
    request.setValue(String(credentials.maxBytes), forHTTPHeaderField: "X-Dosya-Max-Bytes")
    if let folder = credentials.folderPath {
      request.setValue(headerText(monthFolder(folder, createdAt: createdAt, calendar: calendar)), forHTTPHeaderField: "X-Dosya-Folder-Path")
    }
    if createdAt > 0 {
      // The capture time for both, as the app sends it.
      request.setValue(String(createdAt * 1000), forHTTPHeaderField: "X-Dosya-Source-Created")
      request.setValue(String(createdAt * 1000), forHTTPHeaderField: "X-Dosya-Source-Modified")
    }
    return request
  }

  /// The same upload again, with the token and the network rule of today.
  static func refreshed(_ request: URLRequest, _ credentials: UploadCredentials) -> URLRequest {
    var fresh = request
    authorize(&fresh, credentials)
    return fresh
  }

  private static func authorize(_ request: inout URLRequest, _ credentials: UploadCredentials) {
    request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
    // Not documented to be honoured for these jobs. What keeps them off
    // mobile data is PhotosUploadBridge's option on iOS 27, and before that
    // only that nothing is queued while the phone is on it.
    request.allowsCellularAccess = !credentials.wifiOnly
    request.allowsExpensiveNetworkAccess = !credentials.wifiOnly
  }

  /// Which row a job was for. Nil for a job that is not one of ours.
  static func key(of request: URLRequest) -> LedgerKey? {
    guard let workspaceId = request.value(forHTTPHeaderField: "X-Dosya-Workspace"),
      let row = request.value(forHTTPHeaderField: "X-Dosya-Ledger-Row")
    else { return nil }
    return LedgerKey(workspaceId: workspaceId, localId: row)
  }

  /// False when the request surely carries an older token than the current.
  static func carriesToken(of credentials: UploadCredentials, _ request: URLRequest) -> Bool {
    guard let sent = request.value(forHTTPHeaderField: "Authorization") else { return true }
    return sent == "Bearer \(credentials.token)"
  }

  /// Capture dates are filed by the phone's own calendar day, like
  /// `resolveBackupFolder` in src/backup/folders.ts does.
  static var localCalendar: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    return calendar
  }

  static func monthFolder(_ base: String, createdAt: Int64, calendar: Calendar) -> String {
    let parts = calendar.dateComponents([.year, .month], from: Date(timeIntervalSince1970: TimeInterval(createdAt)))
    return String(format: "%@/%d/%02d", base, parts.year ?? 1970, parts.month ?? 1)
  }

  /// IMG_1.HEIC -> IMG_1.MOV, as `siblingName` in src/backup/livePhoto.ts.
  static func pairName(_ still: String) -> String {
    guard let dot = still.lastIndex(of: "."), dot != still.startIndex else { return still + ".MOV" }
    return String(still[..<dot]) + ".MOV"
  }

  private static let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -_.()/+,")
  /// RFC 8187 attr-char.
  private static let attrChar = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$&+-.^_`|~")

  /// Plain when it can only be read one way, an RFC 8187 value otherwise.
  static func headerText(_ text: String) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespaces) == text
    if trimmed, text.unicodeScalars.allSatisfy({ plain.contains($0) }) { return text }
    return "UTF-8''" + (text.addingPercentEncoding(withAllowedCharacters: attrChar) ?? "")
  }

  /// The same answer AssetStager.mime gives for a copy the app exports.
  static func contentType(uti: String, filename: String, kind: UploadResourceKind) -> String {
    if kind == .pairedVideo || kind == .fullSizePairedVideo { return "video/quicktime" }
    if let mime = UTType(uti)?.preferredMIMEType { return mime }
    switch (filename as NSString).pathExtension.lowercased() {
    case "heic": return "image/heic"
    case "jpg", "jpeg": return "image/jpeg"
    case "png": return "image/png"
    case "mov": return "video/quicktime"
    case "mp4": return "video/mp4"
    default: return "application/octet-stream"
    }
  }
}
