import Foundation

extension WorkspaceDTO: Identifiable {}
extension FolderDTO: Identifiable {}
extension FileDTO: Identifiable {}

/// Browsing state shared by the iMessage app (picks a file) and the Share
/// Extension (picks a folder). Vault workspaces never appear: APIClient's
/// workspace list already drops them.
@MainActor
final class BrowserModel: ObservableObject {
  enum State: Equatable {
    case loading
    case signedOut
    /// The app's own lock (PIN / Face ID) is closed, see Core_AppLock.swift.
    case locked
    case failed(String)
    case ready
  }

  @Published private(set) var state: State = .loading
  @Published private(set) var workspaces: [WorkspaceDTO] = []
  @Published private(set) var workspace: WorkspaceDTO?
  /// Folders from the workspace root down to the one shown; empty = root.
  @Published private(set) var path: [FolderDTO] = []
  @Published private(set) var folders: [FolderDTO] = []
  @Published private(set) var files: [FileDTO] = []
  /// Newest files of the whole workspace, shown at its root (up to 5).
  @Published private(set) var recent: [FileDTO] = []
  @Published var query = ""
  /// The folder (or search) has more files than the pages loaded so far.
  @Published private(set) var hasMore = false

  private let fetcher: BrowserFetching
  private let isAppLocked: () -> Bool
  private var loadTask: Task<Void, Never>?
  private var page = 1
  private var loadingMore = false
  /// What `start` was last asked for, so a retry before any workspace loaded
  /// (locked, signed out or offline at the time) starts over.
  private var startRequest: (workspaceId: String?, path: [FolderDTO]) = (nil, [])

  init(fetcher: BrowserFetching = APIBrowserFetcher(), isAppLocked: @escaping () -> Bool = { AppLock.isLocked() }) {
    self.fetcher = fetcher
    self.isAppLocked = isAppLocked
  }

  var folderId: String? { path.last?.id }
  var isSearching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

  /// Opens `workspaceId` (falling back to the first workspace) at `path`.
  func start(workspaceId: String? = nil, path initialPath: [FolderDTO] = []) {
    startRequest = (workspaceId, initialPath)
    run {
      let list = try await self.fetcher.workspaces()
      try Task.checkCancellation()
      self.workspaces = list
      guard let first = list.first(where: { $0.id == workspaceId }) ?? list.first else {
        self.workspace = nil
        self.folders = []
        self.files = []
        return
      }
      let keepPath = first.id == workspaceId
      self.workspace = first
      self.path = keepPath ? initialPath : []
      try await self.load()
    }
  }

  func select(_ workspace: WorkspaceDTO) {
    self.workspace = workspace
    path = []
    query = ""
    run { try await self.load() }
  }

  func open(_ folder: FolderDTO) {
    path.append(folder)
    query = ""
    run { try await self.load() }
  }

  /// Back to the folder at `index` in `path`; -1 = workspace root.
  func pop(to index: Int) {
    path = Array(path.prefix(index + 1))
    query = ""
    run { try await self.load() }
  }

  func reload() {
    guard workspace != nil else {
      start(workspaceId: startRequest.workspaceId, path: startRequest.path)
      return
    }
    run { try await self.load() }
  }

  /// Loads the first page of what `workspace`, `path` and `query` describe.
  /// Results are applied only if this load is still current: a slow answer
  /// for a workspace the user already left must not replace the new one.
  private func load() async throws {
    guard let ws = workspace else { return }
    let q = query.trimmingCharacters(in: .whitespaces)
    let search = q.isEmpty ? nil : q
    let atRoot = path.isEmpty && search == nil
    let fetcher = self.fetcher
    let folderId = self.folderId
    async let listing = fetcher.listing(workspaceId: ws.id, folderId: folderId, query: search, page: 1)
    // Best effort: a member without the dashboard permission still browses.
    let recentFiles = atRoot ? ((try? await fetcher.recent(workspaceId: ws.id)) ?? []) : []
    let result = try await listing
    try Task.checkCancellation()
    recent = recentFiles
    folders = search == nil ? (result.folders ?? []).filter { Self.isOpen($0.lock_mode) } : []
    files = result.files ?? []
    page = 1
    hasMore = (result.pagination?.total_pages ?? 1) > 1
  }

  /// Appends the next page; called when the list's last row appears.
  func loadMore() {
    guard hasMore, !loadingMore, state == .ready, let ws = workspace else { return }
    guard !lockIfAppLocked() else { return }
    loadingMore = true
    let q = query.trimmingCharacters(in: .whitespaces)
    let next = page + 1
    let folderId = self.folderId
    let fetcher = self.fetcher
    let current = loadTask
    Task {
      defer { loadingMore = false }
      guard let result = try? await fetcher.listing(workspaceId: ws.id, folderId: folderId,
                                                    query: q.isEmpty ? nil : q, page: next),
            current == loadTask  // a navigation since then owns the list now
      else { return }
      files += result.files ?? []
      page = next
      hasMore = (result.pagination?.total_pages ?? 1) > next
    }
  }

  /// One load at a time: a newer navigation cancels the one in flight.
  private func run(_ work: @escaping () async throws -> Void) {
    loadTask?.cancel()
    guard !lockIfAppLocked() else { return }
    state = .loading
    loadTask = Task {
      do {
        try await work()
        if !Task.isCancelled { state = .ready }
      } catch is CancellationError {
      } catch DosyaAPIFailure.notSignedIn {
        state = .signedOut
      } catch {
        if !Task.isCancelled { state = .failed(Self.message(for: error)) }
      }
    }
  }

  /// Every navigation, search and page goes through this first. While the
  /// app's lock is closed nothing is fetched, and what was already listed is
  /// dropped so it is not left on screen behind the message.
  private func lockIfAppLocked() -> Bool {
    guard isAppLocked() else { return false }
    loadTask?.cancel()
    loadTask = nil
    folders = []
    files = []
    recent = []
    hasMore = false
    state = .locked
    return true
  }

  /// Folders under a lock are left out: neither extension can ask for the
  /// passphrase (same rule as the Files location).
  static func isOpen(_ lockMode: String?) -> Bool {
    guard let lockMode, !lockMode.isEmpty else { return true }
    return lockMode == "none"
  }

  static func message(for error: Error) -> String {
    if let api = error as? APIError { return api.message }
    if error is DosyaAPIFailure || error is RefreshLock.Timeout || error is URLError {
      return String(localized: "dosya.dev is not answering. Check your connection and try again.")
    }
    return error.localizedDescription
  }
}
