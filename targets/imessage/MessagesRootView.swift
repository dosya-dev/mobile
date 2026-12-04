import SwiftUI

@MainActor
final class MessagesState: ObservableObject {
  @Published var compact = true
  @Published var busyFileId: String?
  @Published var error: String?
  @Published var options = LinkOptions()
  @Published var showingOptions = false
  /// Options was tapped in the compact drawer: present the sheet once the
  /// drawer has finished expanding (presenting during the transition can fail).
  var optionsAfterExpand = false
  /// The link just inserted, to show the expiry the server really gave it.
  @Published var lastSent: SentLink?
  let browser = BrowserModel()

  var insert: (URL) -> Void = { _ in }
  var expand: () -> Void = {}
  var openApp: () -> Void = {}

  private static let defaults = UserDefaults(suiteName: "group.dev.dosya.app")
  private static let workspaceKey = "imessage.lastWorkspaceId"

  var lastWorkspaceId: String? { Self.defaults?.string(forKey: Self.workspaceKey) }

  func send(_ file: FileDTO) {
    guard busyFileId == nil else { return }
    busyFileId = file.id
    error = nil
    let options = self.options
    Task {
      defer { busyFileId = nil }
      do {
        let sent = try await ShareLinkService.create(fileId: file.id, options: options)
        lastSent = sent
        if let ws = browser.workspace?.id { Self.defaults?.set(ws, forKey: Self.workspaceKey) }
        // A password is for one link; keep the expiry choice for the next.
        self.options.password = ""
        insert(sent.url)
      } catch DosyaAPIFailure.notSignedIn {
        browser.reload()
      } catch {
        self.error = BrowserModel.message(for: error)
      }
    }
  }
}

struct MessagesRootView: View {
  @ObservedObject var state: MessagesState
  @ObservedObject var browser: BrowserModel

  var body: some View {
    VStack(spacing: 0) {
      BrowserView(
        model: browser,
        onFile: { state.send($0) },
        busyFileId: state.busyFileId,
        compact: state.compact,
        onSignIn: state.openApp
      )
      if let error = state.error {
        Text(error)
          .font(.footnote)
          .foregroundColor(.red)
          .padding(.horizontal, 16)
          .padding(.vertical, 6)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      if browser.state == .ready && browser.workspace != nil {
        optionsBar
      }
    }
    .sheet(isPresented: $state.showingOptions) {
      OptionsSheet(options: $state.options) { state.showingOptions = false }
    }
    // A new expiry applies to the next link: stop describing the last one.
    // (Not the password: it is cleared on purpose right after each send.)
    .onChange(of: state.options.expiresInDays) { _ in state.lastSent = nil }
  }

  private var optionsBar: some View {
    HStack {
      Image(systemName: state.lastSent != nil ? "checkmark.circle.fill"
            : state.options.password.isEmpty ? "link" : "lock.fill")
        .foregroundColor(state.lastSent != nil ? .green : .secondary)
      Text(state.lastSent.map(OptionsSheet.sentSummary) ?? OptionsSheet.summary(state.options))
        .font(.footnote)
        .foregroundColor(.secondary)
        .lineLimit(1)
      Spacer()
      Button(String(localized: "Options")) {
        if state.compact {
          state.optionsAfterExpand = true
          state.expand()
        } else {
          state.showingOptions = true
        }
      }
      .font(.footnote.weight(.semibold))
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .background(Color(.secondarySystemBackground))
  }
}

struct OptionsSheet: View {
  @Binding var options: LinkOptions
  var done: () -> Void

  static func label(_ days: Int?) -> String {
    switch days {
    case nil: return String(localized: "Default")
    case 0?: return String(localized: "Never")
    case 1?: return String(localized: "24 hours")
    case 7?: return String(localized: "7 days")
    case 30?: return String(localized: "30 days")
    default: return String(localized: "90 days")
    }
  }

  /// The expiry of a link that was just sent, as the server set it.
  static func sentSummary(_ sent: SentLink) -> String {
    let when = sent.expiresAt.map { $0.formatted(date: .abbreviated, time: .omitted) } ?? String(localized: "Never")
    return String(localized: "Expires") + " · " + when
  }

  static func summary(_ options: LinkOptions) -> String {
    let expiry = String(localized: "Expires") + " · " + label(options.expiresInDays)
    return options.password.isEmpty ? expiry : String(localized: "Password-protected") + " · " + expiry
  }

  var body: some View {
    NavigationView {
      Form {
        Section {
          Picker(String(localized: "Expires"), selection: $options.expiresInDays) {
            ForEach(LinkOptions.expiryChoices, id: \.self) { days in
              Text(Self.label(days)).tag(days)
            }
          }
        } footer: {
          Text(String(localized: "Free plan links last up to 7 days."))
        }
        Section {
          SecureField(String(localized: "Password (optional)"), text: $options.password)
            .textContentType(.newPassword)
        } footer: {
          Text(String(localized: "Used for the next link you send, then cleared."))
        }
      }
      .navigationTitle(String(localized: "Link settings"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(String(localized: "Done"), action: done)
        }
      }
    }
    .navigationViewStyle(.stack)
  }
}
