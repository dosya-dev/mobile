import AVFoundation
import UIKit

/// A full-screen camera that ends at the first QR code of ours it sees.
final class CodeScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  private let prefix: String
  private let hint: String
  private let done: (String?) -> Void
  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "dev.dosya.computer-transfer.camera")
  private var preview: AVCaptureVideoPreviewLayer?
  private var finished = false

  init(prefix: String, hint: String, done: @escaping (String?) -> Void) {
    self.prefix = prefix
    self.hint = hint
    self.done = done
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
  }
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    let output = AVCaptureMetadataOutput()
    guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
          session.canAddInput(input), session.canAddOutput(output) else { return }
    session.addInput(input)
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr]
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    view.layer.addSublayer(layer)
    preview = layer

    let label = UILabel()
    label.text = hint
    label.textColor = .white
    label.font = .preferredFont(forTextStyle: .headline)
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.textAlignment = .center
    let close = UIButton(type: .close)
    close.overrideUserInterfaceStyle = .dark
    close.addAction(UIAction { [weak self] _ in self?.finish(nil) }, for: .touchUpInside)
    for v in [label, close] { v.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(v) }
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      close.topAnchor.constraint(equalTo: safe.topAnchor, constant: 12),
      close.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      close.widthAnchor.constraint(equalToConstant: 44),
      close.heightAnchor.constraint(equalToConstant: 44),
      label.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
      label.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
      label.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -40),
    ])
    queue.async { [session] in session.startRunning() }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
  }

  override func accessibilityPerformEscape() -> Bool { finish(nil); return true }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    for case let code as AVMetadataMachineReadableCodeObject in objects {
      if let value = code.stringValue, value.hasPrefix(prefix) { return finish(value) }
    }
  }

  private func finish(_ value: String?) {
    guard !finished else { return }
    finished = true
    queue.async { [session] in session.stopRunning() }
    dismiss(animated: true) { [done] in done(value) }
  }
}
