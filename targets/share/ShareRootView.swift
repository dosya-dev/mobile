import ImageIO
import SwiftUI

@MainActor
final class ShareModel: ObservableObject {
  enum Phase: Equatable {
    case preparing
    case signedOut
    /// The app's own lock (PIN / Face ID) is closed, see Core_AppLock.swift.
    case locked
    case nothingToUpload
    case ready
    case choosingFolder
    case uploading(index: Int, fraction: Double)
    case failed(String)
  }

  @Published private(set) var phase: Phase = .preparing
  @Published private(set) var files: [IncomingFile] = []
  @Published private(set) var unreadable: [String] = []
  @Published private(set) var workspaceId: String?
  @Published private(set) var workspaceName: String?
  @Published private(set) var folderPath: [LastDestination.Crumb] = []
  let browser = BrowserModel()

  private let complete: () -> Void
  private let cancelRequest: () -> Void
  private var uploadTask: Task<Void, Never>?
  private var items: [NSExtensionItem] = []

  init(complete: @escaping () -> Void, cancel: @escaping () -> Void) {
    self.complete = complete
    self.cancelRequest = cancel
  }

  var destinationLabel: String {
    ([workspaceName ?? ""] + folderPath.map(\.name)).joined(separator: " / ")
  }

  func start(_ items: [NSExtensionItem]) {
    self.items = items
    Task {
      let userId = SessionKeychain.load()?.userId
      guard userId != nil else {
        phase = .signedOut
        return
      }
      // Before the destination is looked up: that request lists workspaces.
      guard !AppLock.isLocked() else {
        phase = .locked
        return
      }
      let loaded = await IncomingItems.load(from: items)
      files = loaded.files
      unreadable = loaded.unreadable
      guard !files.isEmpty else {
        phase = .nothingToUpload
        return
      }
      await resolveDestination(userId: userId)
    }
  }

  /// The last folder this account shared into, else the first workspace's root.
  private func resolveDestination(userId: String?) async {
    do {
      let workspaces = try await APIClient.shared.workspaces(fresh: true)
      let saved = LastDestination.load(for: userId)
      if let saved, let ws = workspaces.first(where: { $0.id == saved.workspaceId }) {
        workspaceId = ws.id
        workspaceName = ws.name
        folderPath = await Self.stillValid(saved.folderPath) ? saved.folderPath : []
      } else if let ws = workspaces.first {
        workspaceId = ws.id
        workspaceName = ws.name
        folderPath = []
      } else {
        phase = .failed(String(localized: "No workspaces to show."))
        return
      }
      phase = .ready
    } catch DosyaAPIFailure.notSignedIn {
      phase = .signedOut
    } catch {
      phase = .failed(BrowserModel.message(for: error))
    }
  }

  /// The remembered folder may have been deleted or trashed since last time.
  private static func stillValid(_ path: [LastDestination.Crumb]) async -> Bool {
    guard let leaf = path.last else { return true }
    do {
      let folder = try await APIClient.shared.get(FolderResponse.self, "/api/folders/\(leaf.id)").folder
      return LastDestination.keepsFolder(lookupStatus: 200, isDeleted: folder.is_deleted == 1)
    } catch let error as APIError {
      return LastDestination.keepsFolder(lookupStatus: error.status, isDeleted: false)
    } catch {
      return LastDestination.keepsFolder(lookupStatus: nil, isDeleted: false)
    }
  }

  /// "Try again" on the locked message: start over if nothing was read yet,
  /// otherwise back to the summary (Upload checks the lock again).
  func retryAfterUnlock() {
    guard !AppLock.isLocked() else { return }
    if files.isEmpty {
      phase = .preparing
      start(items)
    } else if workspaceId == nil {
      // Read, but the destination never loaded: upload() looks it up.
      phase = .ready
      upload()
    } else {
      phase = .ready
    }
  }

  func chooseFolder() {
    let path = folderPath.map {
      FolderDTO(id: $0.id, name: $0.name, parent_id: nil, workspace_id: workspaceId, lock_mode: nil,
                is_deleted: nil, created_at: nil, updated_at: nil)
    }
    browser.start(workspaceId: workspaceId, path: path)
    phase = .choosingFolder
  }

  func useBrowserFolder() {
    guard let ws = browser.workspace else { return }
    workspaceId = ws.id
    workspaceName = ws.name
    folderPath = browser.path.map { LastDestination.Crumb(id: $0.id, name: $0.name) }
    phase = .ready
  }

  func backFromBrowser() { phase = .ready }

  func cancel() {
    uploadTask?.cancel()
    cancelRequest()
  }

  /// Uploads what is still in `files`. Each file leaves the list once it is
  /// uploaded (and its temp copy is deleted), so a retry, or a retry into a
  /// different folder, sends only what is left and never a file twice.
  func upload() {
    guard uploadTask == nil else { return }
    // Checked when an upload starts; one already running is left to finish.
    guard !AppLock.isLocked() else {
      phase = .locked
      return
    }
    guard let workspaceId else {
      // The destination never loaded (offline when the sheet opened): Retry
      // means "try that again".
      phase = .preparing
      Task { await resolveDestination(userId: SessionKeychain.load()?.userId) }
      return
    }
    let folderId = folderPath.last?.id
    uploadTask = Task {
      defer { uploadTask = nil }
      // Ask for a little time if the user leaves the share sheet's host app.
      // If iOS takes it back, stop cleanly: what finished has left the list,
      // and Upload continues with the rest.
      let activity = ExpiringActivity(reason: "Uploading to dosya", onExpire: { [weak self] in
        Task { @MainActor in self?.uploadTask?.cancel() }
      })
      defer { activity.end() }
      do {
        while let file = files.first {
          phase = .uploading(index: 0, fraction: 0)
          _ = try await Uploader.uploadNew(file.url, name: file.name, mime: file.mime, workspaceId: workspaceId,
                                           folderId: folderId) { fraction in
            Task { @MainActor in
              if case .uploading(0, _) = self.phase { self.phase = .uploading(index: 0, fraction: fraction) }
            }
          }
          files.removeFirst()
          try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent())
        }
        if let userId = SessionKeychain.load()?.userId {
          LastDestination(userId: userId, workspaceId: workspaceId, folderPath: folderPath).save()
        }
        complete()
      } catch is CancellationError {
        // Stopped by background expiry (Cancel closes the sheet instead).
        if !files.isEmpty { phase = .ready }
      } catch DosyaAPIFailure.notSignedIn {
        phase = .signedOut
      } catch is Uploader.NameCollision {
        phase = .failed(String(localized: "Too many files with this name in the folder. Rename it and try again."))
      } catch {
        phase = .failed(BrowserModel.message(for: error))
      }
    }
  }
}

struct ShareRootView: View {
  @ObservedObject var model: ShareModel
  @ObservedObject var browser: BrowserModel

  var body: some View {
    NavigationView {
      content
        .navigationBarTitleDisplayMode(.inline)
    }
    .navigationViewStyle(.stack)
  }

  @ViewBuilder
  private var content: some View {
    switch model.phase {
    case .preparing:
      ProgressView().navigationTitle(String(localized: "Save to dosya.dev")).toolbar { cancelItem }
    case .signedOut:
      // Text only: a share extension has no supported way to open its app
      // (the iMessage app does, through its extension context).
      message(String(localized: "Sign in to dosya to use it here.")) { EmptyView() }
    case .locked:
      // Like signed out, a share extension cannot open its app: say what to
      // do, and let the user come back to this sheet afterwards.
      message(String(localized: "Unlock dosya.dev")) {
        Button(String(localized: "Try again"), action: model.retryAfterUnlock)
      }
    case .nothingToUpload:
      message(String(localized: "There is nothing here dosya can save.")) { EmptyView() }
    case .choosingFolder:
      BrowserView(model: browser, onFile: nil, busyFileId: nil, compact: false, onSignIn: nil)
        .navigationTitle(String(localized: "Choose a folder"))
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(String(localized: "Back"), action: model.backFromBrowser)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button(String(localized: "Save here"), action: model.useBrowserFolder)
              .disabled(browser.state != .ready || browser.workspace == nil)
          }
        }
    case .ready, .uploading, .failed:
      summary
    }
  }

  private var uploadingIndex: Int? {
    if case .uploading(let index, _) = model.phase { return index }
    return nil
  }

  private var summary: some View {
    Form {
      Section(String(localized: "Save to")) {
        Button(action: model.chooseFolder) {
          HStack {
            Label(model.destinationLabel, systemImage: "folder.fill").foregroundColor(.primary).lineLimit(1)
            Spacer()
            Text(String(localized: "Change")).foregroundColor(.accentColor)
          }
        }
        .disabled(uploadingIndex != nil)
      }
      Section(String(localized: "\(model.files.count) items")) {
        ForEach(Array(model.files.enumerated()), id: \.element.id) { index, file in
          row(file, index: index)
        }
        // Could not be copied out of the sharing app: listed, never uploaded.
        ForEach(model.unreadable, id: \.self) { name in
          HStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
              .foregroundColor(.orange)
              .frame(width: 40, height: 40)
            Text(name).foregroundColor(.secondary).lineLimit(1)
          }
        }
      }
      if case .failed(let text) = model.phase {
        Section {
          Text(text).foregroundColor(.red)
        }
      }
      if uploadingIndex != nil {
        Section {
          Text(String(localized: "Keep this open until the upload finishes."))
            .font(.footnote).foregroundColor(.secondary)
        }
      }
    }
    .navigationTitle(String(localized: "Save to dosya.dev"))
    .toolbar {
      cancelItem
      ToolbarItem(placement: .confirmationAction) {
        if uploadingIndex != nil {
          ProgressView()
        } else {
          Button(isFailed ? String(localized: "Retry") : String(localized: "Upload"), action: model.upload)
            .font(.body.weight(.semibold))
        }
      }
    }
  }

  private var isFailed: Bool {
    if case .failed = model.phase { return true }
    return false
  }

  private var cancelItem: some ToolbarContent {
    ToolbarItem(placement: .cancellationAction) {
      Button(String(localized: "Cancel"), action: model.cancel)
    }
  }

  private func row(_ file: IncomingFile, index: Int) -> some View {
    HStack(spacing: 12) {
      Thumbnail(file: file)
      VStack(alignment: .leading, spacing: 2) {
        Text(file.name).lineLimit(1)
        Text(ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file))
          .font(.caption).foregroundColor(.secondary)
        if case .uploading(index, let fraction) = model.phase {
          ProgressView(value: fraction)
        }
      }
    }
  }

  private func message<A: View>(_ text: String, @ViewBuilder action: () -> A) -> some View {
    VStack(spacing: 16) {
      Text(text).multilineTextAlignment(.center)
      action()
    }
    .padding(24)
    .navigationTitle(String(localized: "Save to dosya.dev"))
    .toolbar { cancelItem }
  }
}

/// A small preview for images, read downsampled from disk; an icon otherwise.
private struct Thumbnail: View {
  let file: IncomingFile
  @State private var image: UIImage?

  var body: some View {
    Group {
      if let image {
        Image(uiImage: image).resizable().scaledToFill()
      } else {
        Image(systemName: file.mime.hasPrefix("video/") ? "film" : file.isImage ? "photo" : "doc")
          .foregroundColor(.accentColor)
      }
    }
    .frame(width: 40, height: 40)
    .clipped()
    .cornerRadius(6)
    .task {
      guard file.isImage else { return }
      image = await Task.detached { Self.downsample(file.url, to: 120) }.value
    }
  }

  private static func downsample(_ url: URL, to pixels: CGFloat) -> UIImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: pixels,
      kCGImageSourceCreateThumbnailWithTransform: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map(UIImage.init)
  }
}
