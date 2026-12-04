import SwiftUI
import UIKit

/// "dosya" in the share sheet. Copies the shared items to files, lets the user
/// confirm or change the destination folder, and uploads them while the sheet
/// stays open.
final class ShareViewController: UIViewController {
  private var model: ShareModel?

  override func viewDidLoad() {
    super.viewDidLoad()
    let model = ShareModel(
      complete: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) },
      cancel: { [weak self] in
        self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
      }
    )
    self.model = model
    let host = UIHostingController(rootView: ShareRootView(model: model, browser: model.browser))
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
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    model.start(items)
  }
}
