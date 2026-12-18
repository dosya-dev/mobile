import SwiftUI

/// Workspace switcher, breadcrumb, search and a folder/file list. Shared by the
/// iMessage app (files are tappable) and the Share Extension (folders only).
/// Written for iOS 15: no NavigationStack, navigation is the model's `path`.
struct BrowserView: View {
  @ObservedObject var model: BrowserModel
  /// Show files and call `onFile` when one is tapped; nil lists folders only.
  var onFile: ((FileDTO) -> Void)?
  /// The file whose link is being created (spinner on its row).
  var busyFileId: String?
  var compact = false
  /// Opens the app to sign in; nil where the host cannot open apps (share sheet).
  var onSignIn: (() -> Void)?

  var body: some View {
    VStack(spacing: 0) {
      // Locked: no workspace or folder names either.
      if model.state != .locked {
        header
        Divider()
      }
      content
    }
  }

  // MARK: Header

  private var header: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        workspaceMenu
        Spacer(minLength: 0)
      }
      if !compact && onFile != nil {
        searchField
      }
      if !model.path.isEmpty && !model.isSearching {
        breadcrumb
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }

  private var workspaceMenu: some View {
    Menu {
      ForEach(model.workspaces) { ws in
        Button {
          model.select(ws)
        } label: {
          if ws.id == model.workspace?.id {
            Label(ws.name, systemImage: "checkmark")
          } else {
            Text(ws.name)
          }
        }
      }
    } label: {
      HStack(spacing: 4) {
        Text(model.workspace?.name ?? String(localized: "dosya"))
          .font(.headline)
          .lineLimit(1)
        if model.workspaces.count > 1 {
          Image(systemName: "chevron.down").font(.caption.weight(.semibold))
        }
      }
      .foregroundColor(.primary)
    }
    .disabled(model.workspaces.count < 2)
  }

  private var searchField: some View {
    HStack(spacing: 6) {
      Image(systemName: "magnifyingglass").foregroundColor(.secondary)
      TextField(String(localized: "Search"), text: $model.query)
        .textFieldStyle(.plain)
        .submitLabel(.search)
        .onSubmit { model.reload() }
      if model.isSearching {
        Button {
          model.query = ""
          model.reload()
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundColor(.secondary)
        }
        .accessibilityLabel(String(localized: "Clear search"))
      }
    }
    .padding(8)
    .background(Color(.secondarySystemBackground))
    .cornerRadius(10)
  }

  private var breadcrumb: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 4) {
        Button(model.workspace?.name ?? "") { model.pop(to: -1) }
        ForEach(Array(model.path.enumerated()), id: \.element.id) { index, folder in
          Image(systemName: "chevron.right").font(.caption2).foregroundColor(.secondary)
          if index == model.path.count - 1 {
            Text(folder.name).foregroundColor(.primary)
          } else {
            Button(folder.name) { model.pop(to: index) }
          }
        }
      }
      .font(.subheadline)
      .lineLimit(1)
    }
  }

  // MARK: Content

  @ViewBuilder
  private var content: some View {
    switch model.state {
    case .loading:
      centered { ProgressView() }
    case .signedOut:
      centered {
        VStack(spacing: 12) {
          Text(String(localized: "Sign in to dosya to use it here."))
            .multilineTextAlignment(.center)
          if let onSignIn {
            Button(String(localized: "Open dosya"), action: onSignIn)
              .buttonStyle(.borderedProminent)
          }
        }
      }
    case .locked:
      centered {
        VStack(spacing: 12) {
          Image(systemName: "lock.fill").font(.title2).foregroundColor(.secondary)
          Text(String(localized: "Unlock dosya.dev"))
            .multilineTextAlignment(.center)
          if let onSignIn {
            // Messages calls willBecomeActive on the way back, which reloads.
            Button(String(localized: "Open dosya"), action: onSignIn)
              .buttonStyle(.borderedProminent)
          } else {
            Button(String(localized: "Try again")) { model.reload() }
          }
        }
      }
    case .failed(let message):
      centered {
        VStack(spacing: 12) {
          Text(message).multilineTextAlignment(.center).foregroundColor(.secondary)
          Button(String(localized: "Try again")) { model.reload() }
        }
      }
    case .ready:
      if model.workspace == nil {
        centered { Text(String(localized: "No workspaces to show.")).foregroundColor(.secondary) }
      } else {
        list
      }
    }
  }

  private var list: some View {
    List {
      if onFile != nil && !model.recent.isEmpty {
        Section(String(localized: "Recent")) {
          ForEach(model.recent) { fileRow($0) }
        }
      }
      if !model.folders.isEmpty {
        Section {
          ForEach(model.folders) { folder in
            Button {
              model.open(folder)
            } label: {
              HStack {
                Label(folder.name, systemImage: "folder.fill")
                  .foregroundColor(.primary)
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary)
              }
            }
          }
        }
      }
      if onFile != nil {
        Section(model.recent.isEmpty ? "" : String(localized: "In this folder")) {
          ForEach(model.files) { file in
            fileRow(file).onAppear {
              // Next page when the last loaded file scrolls into view.
              if file.id == model.files.last?.id { model.loadMore() }
            }
          }
          if model.hasMore {
            HStack { Spacer(); ProgressView(); Spacer() }
          }
        }
      }
      if model.folders.isEmpty && (onFile == nil || model.files.isEmpty) {
        Text(model.isSearching ? String(localized: "No results") : String(localized: "This folder is empty"))
          .foregroundColor(.secondary)
      }
    }
    .listStyle(.insetGrouped)
  }

  private func fileRow(_ file: FileDTO) -> some View {
    Button {
      onFile?(file)
    } label: {
      HStack(spacing: 12) {
        Image(systemName: FileIcon.symbol(for: file))
          .font(.title3)
          .frame(width: 28)
          .foregroundColor(.accentColor)
        VStack(alignment: .leading, spacing: 2) {
          Text(file.name).foregroundColor(.primary).lineLimit(1)
          if let size = file.size_bytes {
            Text(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))
              .font(.caption).foregroundColor(.secondary)
          }
        }
        Spacer()
        if busyFileId == file.id {
          ProgressView()
        }
      }
    }
    .disabled(busyFileId != nil)
  }

  private func centered<V: View>(@ViewBuilder _ inner: () -> V) -> some View {
    VStack { Spacer(); inner().padding(24); Spacer() }.frame(maxWidth: .infinity)
  }
}

enum FileIcon {
  static func symbol(for file: FileDTO) -> String {
    let mime = file.mime_type ?? ""
    // The API sends extensions dot-prefixed (".pdf").
    let raw = file.extension ?? (file.name as NSString).pathExtension
    let ext = (raw.hasPrefix(".") ? String(raw.dropFirst()) : raw).lowercased()
    if mime.hasPrefix("image/") || ["jpg", "jpeg", "png", "heic", "gif", "webp"].contains(ext) { return "photo" }
    if mime.hasPrefix("video/") || ["mp4", "mov", "mkv", "avi"].contains(ext) { return "film" }
    if mime.hasPrefix("audio/") || ["mp3", "m4a", "wav", "flac"].contains(ext) { return "music.note" }
    if mime == "application/pdf" || ext == "pdf" { return "doc.richtext" }
    if ["zip", "rar", "7z", "tar", "gz"].contains(ext) { return "doc.zipper" }
    return "doc"
  }
}
