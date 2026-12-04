import Foundation

/// Where the last share went, per account. Kept in the App Group so it
/// survives the extension process; ignored when another account signed in.
struct LastDestination: Codable, Equatable {
  let userId: String
  let workspaceId: String
  /// Root to leaf; empty = workspace root.
  let folderPath: [Crumb]

  struct Crumb: Codable, Equatable {
    let id: String
    let name: String
  }

  /// Whether a remembered folder is still a valid destination, from looking
  /// it up (`lookupStatus` nil = the lookup itself failed, e.g. offline). Only
  /// a clear "gone" falls back to the workspace root; anything uncertain keeps
  /// the folder and lets the upload report the real problem.
  static func keepsFolder(lookupStatus: Int?, isDeleted: Bool) -> Bool {
    switch lookupStatus {
    case 404?, 403?: return false
    case let status? where (200..<300).contains(status): return !isDeleted
    default: return true
    }
  }

  private static let key = "share.lastDestination"
  private static var defaults: UserDefaults? { UserDefaults(suiteName: "group.dev.dosya.app") }

  static func load(for userId: String?) -> LastDestination? {
    guard let userId, let data = defaults?.data(forKey: key),
          let saved = try? JSONDecoder().decode(LastDestination.self, from: data),
          saved.userId == userId
    else { return nil }
    return saved
  }

  func save() {
    guard let data = try? JSONEncoder().encode(self) else { return }
    Self.defaults?.set(data, forKey: Self.key)
  }
}
