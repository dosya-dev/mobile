import AVFoundation
import ExpoModulesCore
import Photos
import UIKit

struct TargetRecord: Record {
  @Field var hosts: [String] = []
  @Field var port: Int = 0
  @Field var fingerprint: String = ""
  @Field var token: String = ""

  func target() throws -> ComputerTarget {
    guard let pin = Data(base64Url: fingerprint), pin.count == 32, port > 0, let port = UInt16(exactly: port), !hosts.isEmpty,
          // The token goes into a header line.
          token.range(of: "^[A-Za-z0-9_-]{16,200}$", options: .regularExpression) != nil
    else { throw Exception(name: "BadTarget", description: "bad_code") }
    return ComputerTarget(hosts: hosts, port: port, fingerprint: pin, token: token)
  }
}

private extension Data {
  init?(base64Url text: String) {
    var b64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while b64.count % 4 != 0 { b64 += "=" }
    self.init(base64Encoded: b64)
  }
}

public class DosyaComputerTransferModule: Module {
  private var running: Task<[String: Any], Never>?
  private var page: PageServer?

  public func definition() -> ModuleDefinition {
    Name("DosyaComputerTransfer")
    // Named for this module alone: iOS hands an event to every module that
    // declares its name, and the background upload has an onProgress.
    Events("onTransferProgress")

    /// The text of the QR code, or null when the person closed the camera.
    AsyncFunction("scan") { (prefix: String, hint: String, promise: Promise) in
      AVCaptureDevice.requestAccess(for: .video) { granted in
        DispatchQueue.main.async {
          guard granted else { return promise.reject("camera_denied", "camera_denied") }
          guard let presenter = self.appContext?.utilities?.currentViewController() else {
            return promise.reject("failed", "Nothing to present the camera from")
          }
          presenter.present(CodeScannerController(prefix: prefix, hint: hint) { promise.resolve($0) }, animated: true)
        }
      }
    }

    /// One small question to the computer: /v1/pair or /v1/hello.
    AsyncFunction("ask") { (record: TargetRecord, path: String, body: [String: Any], timeoutMs: Double) -> [String: Any] in
      let target = try record.target()
      do {
        let line = try await ComputerConnection.open(target, timeout: timeoutMs / 1000)
        defer { line.close() }
        return try await line.json(path, token: target.token, body)
      } catch TransferError.refused(_, let code) {
        throw Exception(name: "Refused", description: code, code: code)
      } catch {
        throw Exception(name: "Unreachable", description: "unreachable", code: "unreachable")
      }
    }

    Function("deviceName") { () -> String in UIDevice.current.name }

    AsyncFunction("send") { (record: TargetRecord, allowICloud: Bool) -> [String: Any] in
      let target = try record.target()
      guard self.running == nil else { throw Exception(name: "Busy", description: "busy", code: "busy") }
      return await self.go(TransferRun(target: target, allowICloud: allowICloud) { [weak self] in self?.sendEvent("onTransferProgress", $0) })
    }

    // The same for a computer that has only a browser open. PageServer tells how.

    /// Starts to listen for the page with this key. Returns the address to leave in the room, sealed with it.
    AsyncFunction("openPage") { (key: String) -> String in
      guard let key = Data(base64Url: key), key.count == 32 else { throw Exception(name: "BadTarget", description: "bad_code") }
      self.page?.close()
      do {
        let page = try await PageServer.start(key: key)
        self.page = page
        return try page.address()
      } catch {
        throw Exception(name: "Unreachable", description: "unreachable", code: "unreachable")
      }
    }

    AsyncFunction("askPage") { (path: String, body: [String: Any], timeoutMs: Double) -> [String: Any] in
      do {
        guard let page = self.page else { throw TransferError.unreachable }
        let line = try await page.line(timeout: timeoutMs / 1000)
        defer { page.putBack(line) }
        return try await line.json(path, token: "", body)
      } catch {
        throw Exception(name: "Unreachable", description: "unreachable", code: "unreachable")
      }
    }

    AsyncFunction("sendToPage") { (allowICloud: Bool) -> [String: Any] in
      guard let page = self.page else { throw Exception(name: "Unreachable", description: "unreachable", code: "unreachable") }
      guard self.running == nil else { throw Exception(name: "Busy", description: "busy", code: "busy") }
      return await self.go(TransferRun(page: page, allowICloud: allowICloud) { [weak self] in self?.sendEvent("onTransferProgress", $0) })
    }

    Function("closePage") { () in
      self.page?.close()
      self.page = nil
    }

    /// How much there is to send, and small pictures from all through it.
    AsyncFunction("look") { (tiles: Int) -> [String: Any] in
      let assets = PhotoItems.library()
      let wanted = min(max(tiles, 0), 200)
      let shown = min(wanted, assets.count)
      let pictures = (0..<shown).map { i in
        autoreleasepool { Preview.jpeg(assets.object(at: i * assets.count / shown)).map { "data:image/jpeg;base64," + $0 } ?? "" }
      }
      return ["count": assets.count, "tiles": pictures]
    }

    Function("cancel") { () in self.running?.cancel() }
    OnDestroy {
      self.running?.cancel()
      self.page?.close()
    }
  }

  private func go(_ run: TransferRun) async -> [String: Any] {
    let task = Task.detached(priority: .userInitiated) { await run.run() }
    running = task
    await Self.keepAwake(true)
    let result = await task.value
    await Self.keepAwake(false)
    running = nil
    return result
  }

  /// iOS stops the network of an app whose screen has locked.
  @MainActor private static func keepAwake(_ on: Bool) { UIApplication.shared.isIdleTimerDisabled = on }
}
