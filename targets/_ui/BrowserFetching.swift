import Foundation

/// Where BrowserModel gets its data; a protocol so the model can be tested.
protocol BrowserFetching: Sendable {
  func workspaces() async throws -> [WorkspaceDTO]
  /// `query` searches the whole workspace (folderId is ignored then).
  func listing(workspaceId: String, folderId: String?, query: String?, page: Int) async throws -> ListingResponse
  /// Up to 5 newest files of the workspace.
  func recent(workspaceId: String) async throws -> [FileDTO]
}

struct DashboardResponse: Decodable {
  let recent_files: [FileDTO]?
}

/// The real data source: the dosya.dev API with the shared linked session.
struct APIBrowserFetcher: BrowserFetching {
  static let pageSize = 50

  func workspaces() async throws -> [WorkspaceDTO] {
    try await APIClient.shared.workspaces(fresh: true)
  }

  func listing(workspaceId: String, folderId: String?, query: String?, page: Int) async throws -> ListingResponse {
    var params: [String: String?] = [
      "workspace_id": workspaceId,
      "sort": "newest",
      "per_page": String(Self.pageSize),
      "page": String(page),
    ]
    if let query { params["q"] = query } else { params["folder_id"] = folderId }
    return try await APIClient.shared.get(ListingResponse.self, "/api/files", query: params)
  }

  /// /api/dashboard also computes the workspace's storage figures, so its five
  /// recent files are cached for a few minutes rather than asked for on every
  /// open of the Messages drawer.
  func recent(workspaceId: String) async throws -> [FileDTO] {
    let cache = RecentCache()
    let userId = SessionKeychain.load()?.userId
    if let userId, let hit = cache.get(userId: userId, workspaceId: workspaceId) { return hit }
    let files = try await APIClient.shared.get(DashboardResponse.self, "/api/dashboard",
                                               query: ["workspace_id": workspaceId]).recent_files ?? []
    if let userId { cache.put(files, userId: userId, workspaceId: workspaceId) }
    return files
  }
}

/// Recent files per account and workspace, kept briefly in the App Group.
struct RecentCache {
  static let ttl: TimeInterval = 5 * 60

  private struct Entry: Codable {
    let id: String
    let name: String
    let size: Int64?
    let mime: String?
    let ext: String?
  }

  private struct Stored: Codable {
    let at: TimeInterval
    let files: [Entry]
  }

  private let defaults: UserDefaults?
  private let now: () -> Date

  init(defaults: UserDefaults? = UserDefaults(suiteName: "group.dev.dosya.app"), now: @escaping () -> Date = Date.init) {
    self.defaults = defaults
    self.now = now
  }

  private func key(_ userId: String, _ workspaceId: String) -> String { "recent.\(userId).\(workspaceId)" }

  func get(userId: String, workspaceId: String) -> [FileDTO]? {
    guard let data = defaults?.data(forKey: key(userId, workspaceId)),
          let stored = try? JSONDecoder().decode(Stored.self, from: data),
          now().timeIntervalSince1970 - stored.at < Self.ttl
    else { return nil }
    return stored.files.map {
      FileDTO(id: $0.id, name: $0.name, size_bytes: $0.size, mime_type: $0.mime, extension: $0.ext, folder_id: nil,
              workspace_id: workspaceId, lock_mode: nil, current_version: nil, created_at: nil, updated_at: nil,
              source_modified_at: nil, deleted_at: nil)
    }
  }

  func put(_ files: [FileDTO], userId: String, workspaceId: String) {
    let stored = Stored(at: now().timeIntervalSince1970, files: files.map {
      Entry(id: $0.id, name: $0.name, size: $0.size_bytes, mime: $0.mime_type, ext: $0.extension)
    })
    if let data = try? JSONEncoder().encode(stored) { defaults?.set(data, forKey: key(userId, workspaceId)) }
  }
}
