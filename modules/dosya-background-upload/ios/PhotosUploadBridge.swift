import ExpoModulesCore
import Photos
import UIKit

struct HostCredentialsRecord: Record {
  @Field var token: String = ""
  @Field var workspaceId: String = ""
  @Field var baseUrl: String = ""
  @Field var maxBytes: Double = 0
  @Field var wifiOnly: Bool = true
  @Field var folderPath: String? = nil
  @Field var tokenExpiresAt: Double? = nil

  func contents() -> HostCredentialsFile.Contents {
    HostCredentialsFile.Contents(
      token: token, workspaceId: workspaceId, baseUrl: baseUrl, maxBytes: maxBytes, wifiOnly: wifiOnly,
      folderPath: folderPath, tokenExpiresAt: tokenExpiresAt)
  }
}

struct PhotosUploadOptionsRecord: Record {
  @Field var preventsExpensiveNetworkAccess: Bool? = nil
}

/// The app's side of the photo library's upload extension
/// (targets/photos-upload): switching it on and off, and what it reads.
///
/// Not here: anything from the ledger. expo-sqlite brings its own SQLite, and
/// a second one in this process on the same file drops the first one's locks.
enum PhotosUploadBridge {
  static let appGroup = "group.dev.dosya.app"
  private static let extensionPoint = "com.apple.photos.background-upload"

  static func containerPath() -> String? { container()?.path }

  private static func container() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
  }

  /// Whether this build carries the extension. ExtensionKit extensions are in
  /// Extensions/, not PlugIns/.
  private static let isEmbedded: Bool = {
    let folder = Bundle.main.bundleURL.appendingPathComponent("Extensions")
    let found = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    return found.contains { url in
      let attributes = Bundle(url: url)?.object(forInfoDictionaryKey: "EXAppExtensionAttributes") as? [String: Any]
      return attributes?["EXExtensionPointIdentifier"] as? String == extensionPoint
    }
  }()

  static func isAvailable() -> Bool {
    guard #available(iOS 26.1, *) else { return false }
    // Built with an older SDK there is nothing to switch it on with.
    #if compiler(>=6.2.1)
      return isEmbedded
    #else
      return false
    #endif
  }

  /// Around every statement JS runs on the shared ledger.
  static let ledgerActivity = LedgerActivity(
    isWindowOpen: { ChargeWindows.shared.state.remainingMs() > 0 },
    begin: { onExpire in
      let id = UIApplication.shared.beginBackgroundTask(withName: "dosya-ledger", expirationHandler: onExpire)
      return id == .invalid ? nil : id.rawValue
    },
    end: { UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: $0)) })

  /// Whether iOS can be told to keep these uploads off mobile data. Before
  /// iOS 27 there is no such option: what was handed over on Wi-Fi may be sent
  /// after the phone has left it.
  static func canStayOnWifi() -> Bool {
    #if compiler(>=6.4)
      if #available(iOS 27.0, *) { return isAvailable() }
    #endif
    return false
  }

  static func isEnabled() -> Bool {
    #if compiler(>=6.2.1)
      if #available(iOS 26.1, *), isEmbedded { return PHPhotoLibrary.shared().uploadJobExtensionEnabled }
    #endif
    return false
  }

  /// Answers whether it is on afterwards. Switching it on needs access to the
  /// whole library, and throws without.
  static func setEnabled(_ enabled: Bool, preventsExpensiveNetworkAccess: Bool) throws -> Bool {
    guard isAvailable() else { return false }
    #if compiler(>=6.2.1)
      if #available(iOS 26.1, *) {
        let library = PHPhotoLibrary.shared()
        let isOn = library.uploadJobExtensionEnabled
        #if compiler(>=6.4)
          if #available(iOS 27.0, *) {
            if enabled {
              let options = PHAssetResourceUploadJobOptions()
              options.preventsExpensiveNetworkAccess = preventsExpensiveNetworkAccess
              if isOn { try library.setUploadJobExtensionOptions(options) } else { try library.enableUploadJobExtension(with: options) }
            } else if isOn {
              try library.disableUploadJobExtension()
            }
            return library.uploadJobExtensionEnabled
          }
        #endif
        // Asking for what it already is fails.
        if isOn != enabled { try library.setUploadJobExtensionEnabled(enabled) }
        return library.uploadJobExtensionEnabled
      }
    #endif
    return false
  }

  static func writeCredentials(_ contents: HostCredentialsFile.Contents) throws {
    guard let container = container() else { throw NoContainerException() }
    try HostCredentialsFile.write(contents, container: container)
  }

  static func clearCredentials() throws {
    guard let container = container() else { return }
    try HostCredentialsFile.clear(container: container)
  }

  /// The rest of the state is in the ledger, and JS reads it there
  /// (`getExtensionProgress`): fields left out here arrive as null.
  static func state() -> [String: Any] { ["enabled": isEnabled()] }
}

final class NoContainerException: Exception {
  override var reason: String { "The app group container is not available" }
}
