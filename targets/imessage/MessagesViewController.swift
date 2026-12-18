import Messages
import SwiftUI
import UIKit

/// The dosya app in the Messages drawer. Tapping a file creates a share link
/// and puts it in the message field as plain text: the user still presses
/// Send, and every recipient (iMessage, SMS, another platform) gets a link that
/// Messages previews from the share page.
final class MessagesViewController: MSMessagesAppViewController {
  private let state = MessagesState()
  private var host: UIHostingController<MessagesRootView>?

  override func viewDidLoad() {
    super.viewDidLoad()
    state.insert = { [weak self] url in self?.insert(url) }
    state.expand = { [weak self] in self?.requestPresentationStyle(.expanded) }
    state.openApp = { [weak self] in self?.openApp() }
    let host = UIHostingController(rootView: MessagesRootView(state: state, browser: state.browser))
    addChild(host)
    host.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(host.view)
    NSLayoutConstraint.activate([
      host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      host.view.topAnchor.constraint(equalTo: view.topAnchor),
      host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    host.didMove(toParent: self)
    self.host = host
  }

  override func willBecomeActive(with conversation: MSConversation) {
    super.willBecomeActive(with: conversation)
    state.compact = presentationStyle == .compact
    state.browser.start(workspaceId: state.lastWorkspaceId)
    state.loadPlan()
  }

  override func willTransition(to presentationStyle: MSMessagesAppPresentationStyle) {
    super.willTransition(to: presentationStyle)
    state.compact = presentationStyle == .compact
  }

  override func didTransition(to presentationStyle: MSMessagesAppPresentationStyle) {
    super.didTransition(to: presentationStyle)
    if presentationStyle == .expanded && state.optionsAfterExpand {
      state.optionsAfterExpand = false
      state.showingOptions = true
    } else if presentationStyle == .compact {
      state.optionsAfterExpand = false
    }
  }

  private func insert(_ url: URL) {
    guard let conversation = activeConversation else { return }
    conversation.insertText(url.absoluteString) { [weak self] error in
      DispatchQueue.main.async {
        if let error {
          self?.state.error = error.localizedDescription
        } else {
          self?.requestPresentationStyle(.compact)
        }
      }
    }
  }

  /// Extensions cannot open their app directly except through the context,
  /// which Messages allows for the containing app's own URL scheme.
  private func openApp() {
    guard let url = URL(string: "dosya://") else { return }
    extensionContext?.open(url, completionHandler: nil)
  }
}
