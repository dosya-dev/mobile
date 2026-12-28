import ExpoModulesCore

/// Staging runs on its own serial queue, off the shared Expo async-function
/// queue. A batch of exports is the longest call this module has - an iCloud
/// original can take tens of seconds to come down - and on the shared queue it
/// held up everything behind it: `drain` could not register finished uploads,
/// `pending`/`stagingUsage` could not answer the reconcile, and `cancel` could
/// not stop a run the user had just stopped. Serial, so two staging calls
/// still take it in turns and the budget check inside AssetStager stays sound.
/// `userInitiated` to match the queue it was taken off: a relaunch window is
/// seconds long, and staging demoted below it would not finish inside one.
private let stageQueue = DispatchQueue(label: "dev.dosya.background-upload.stage", qos: .userInitiated)

/// The classifier blocks per asset as well. Its own queue, so it holds up
/// neither the calls above nor a staging batch.
private let classifyQueue = DispatchQueue(label: "dev.dosya.background-upload.classify", qos: .userInitiated)

/// The optional second argument of `stage`. Both fields absent is the call
/// older bundles make with one argument: no deadline, downloads allowed.
struct StageOptionsRecord: Record {
  @Field var deadlineMs: Double? = nil
  @Field var allowNetwork: Bool? = nil

  func options() -> StageOptions {
    StageOptions(deadlineMs: deadlineMs, allowNetwork: allowNetwork ?? true)
  }
}

public class DosyaBackgroundUploadModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DosyaBackgroundUpload")
    Events("onJobFinished", "onProgress", ChargeWindowState.windowEvent, ChargeWindowState.expiringEvent)

    OnCreate {
      BackgroundUploadSession.shared.onJobFinished = { [weak self] payload in self?.sendEvent("onJobFinished", payload) }
      BackgroundUploadSession.shared.onProgress = { [weak self] payload in self?.sendEvent("onProgress", payload) }
      _ = BackgroundUploadSession.shared.session
      // Rows left running by a reboot or a force quit have no task behind them
      // any more; fail them so drain surfaces them and their staged files stop
      // holding the budget. Not before first unlock: the job file cannot be
      // read then, and the task listing may not be complete either.
      BackgroundUploadSession.shared.reconcileWhenUnlocked()
      ChargeWindows.shared.state.attach { [weak self] name, body in self?.sendEvent(name, body) }
    }

    OnDestroy {
      ChargeWindows.shared.state.detach()
    }

    // Per event, so listening for an upload result does not flush a window
    // event before anything listens for windows.
    OnStartObserving(ChargeWindowState.windowEvent) {
      ChargeWindows.shared.state.startListening(ChargeWindowState.windowEvent)
    }
    OnStopObserving(ChargeWindowState.windowEvent) {
      ChargeWindows.shared.state.stopListening(ChargeWindowState.windowEvent)
    }
    OnStartObserving(ChargeWindowState.expiringEvent) {
      ChargeWindows.shared.state.startListening(ChargeWindowState.expiringEvent)
    }
    OnStopObserving(ChargeWindowState.expiringEvent) {
      ChargeWindows.shared.state.stopListening(ChargeWindowState.expiringEvent)
    }

    AsyncFunction("scheduleChargeWindow") { (promise: Promise) in
      ChargeWindows.shared.schedule(.charge) { promise.resolve($0) }
    }
    AsyncFunction("scheduleRefresh") { (promise: Promise) in
      ChargeWindows.shared.schedule(.refresh) { promise.resolve($0) }
    }
    Function("chargeWindowRemainingMs") { () -> Double in ChargeWindows.shared.state.remainingMs() }
    Function("chargeWindowDone") { () in ChargeWindows.shared.state.done() }

    // An id left out of the answer is unknown, not absent from the device.
    AsyncFunction("classify") { (localIds: [String]) -> [[String: Any]] in
      AssetClassifier.classify(localIds).map { ["localId": $0.localId, "local": $0.local] }
    }.runOnQueue(classifyQueue)

    // The raw entries go through untouched: the session records a failed row
    // for a malformed one, which a compactMap here would silently swallow.
    AsyncFunction("enqueue") { (jobs: [[String: Any]], allowsCellular: Bool) in
      BackgroundUploadSession.shared.allowsCellular = allowsCellular
      BackgroundUploadSession.shared.enqueue(jobs)
    }

    AsyncFunction("pending") { () -> [[String: Any]] in BackgroundUploadSession.shared.pending() }
    AsyncFunction("drain") { () -> [[String: Any]] in BackgroundUploadSession.shared.drain() }
    // The non-destructive pair: `drainKeep` reads the finished rows and `ack`
    // removes the ones JS has recorded. `drain` keeps removing on its own for
    // bundles that predate the pair.
    AsyncFunction("drainKeep") { () -> [[String: Any]] in BackgroundUploadSession.shared.drainKeep() }
    AsyncFunction("ack") { (jobIds: [String]) in BackgroundUploadSession.shared.ack(jobIds: jobIds) }
    AsyncFunction("cancel") { (jobIds: [String]) in BackgroundUploadSession.shared.cancel(jobIds: jobIds) }

    // JS has queued what it could inside a background relaunch; iOS may
    // suspend the app again. A no-op when no relaunch window is open.
    AsyncFunction("finishRelaunch") { () in BackgroundUploadSession.shared.releaseRelaunchFromJS() }

    // Milliseconds left in the open relaunch window, or -1 when none is open.
    // JS sizes its staging deadline from this, so time spent booting and
    // restoring the session is not counted twice.
    AsyncFunction("relaunchWindowRemainingMs") { () -> Double in
      BackgroundUploadSession.shared.relaunchWindowRemainingMs()
    }.runOnQueue(.main)

    // Epoch ms at which the open relaunch window began, 0 when none is open.
    AsyncFunction("relaunchWindowOpenedAt") { () -> Double in
      BackgroundUploadSession.shared.relaunchWindowOpenedAtMs()
    }.runOnQueue(.main)

    AsyncFunction("stagingUsage") { () -> [String: Any] in
      let u = BackgroundUploadStore.shared.usage()
      return ["bytes": u.bytes, "files": u.files, "bigFiles": u.bigFiles, "bigBytes": u.bigBytes]
    }

    AsyncFunction("removeStaged") { (paths: [String]) in
      BackgroundUploadStore.shared.remove(paths: paths)
    }

    // The caller names everything it still owns; whatever else is sitting in
    // the staging directory belongs to nobody and is holding the budget.
    AsyncFunction("sweepStaging") { (keepPaths: [String]) in
      BackgroundUploadStore.shared.sweepStaging(keepPaths: keepPaths)
    }

    // `options` is a trailing optional, so a bundle that passes one argument
    // is still accepted. The function returns its value rather than taking a
    // Promise: the stager blocks this queue per export anyway, and a trailing
    // Promise parameter would stop the argument before it counting as
    // optional.
    AsyncFunction("stage") { (assets: [[String: String]], options: StageOptionsRecord?) -> [String: Any] in
      let reqs = assets.compactMap { a -> (localId: String, kind: String)? in
        guard let id = a["localId"] else { return nil }
        return (id, a["kind"] ?? "original")
      }
      let outcome = AssetStager.stage(reqs, options: options?.options() ?? StageOptions(), into: BackgroundUploadStore.shared)
      return [
        "staged": outcome.staged.map { s -> [String: Any] in
          ["localId": s.localId, "kind": s.kind, "path": s.path, "size": s.size, "filename": s.filename, "mime": s.mime, "elapsedMs": s.elapsedMs]
        },
        "failed": outcome.failed.map { ["localId": $0.localId, "kind": $0.kind, "reason": $0.reason] },
      ]
    }.runOnQueue(stageQueue)

    // The photo library's upload extension (targets/photos-upload), which
    // sends files from a process of its own.
    Function("appGroupContainerPath") { () -> String? in PhotosUploadBridge.containerPath() }
    // Synchronous, on the JS thread: asked before every statement on the
    // shared ledger, and answered without a trip through a queue.
    Function("beginLedgerWork") { () -> Bool in PhotosUploadBridge.ledgerActivity.start() }
    Function("endLedgerWork") { () in PhotosUploadBridge.ledgerActivity.finish() }
    Function("photosUploadExtensionAvailable") { () -> Bool in PhotosUploadBridge.isAvailable() }
    Function("photosUploadExtensionStaysOnWifi") { () -> Bool in PhotosUploadBridge.canStayOnWifi() }
    AsyncFunction("setPhotosUploadExtensionEnabled") { (enabled: Bool, options: PhotosUploadOptionsRecord?) -> Bool in
      try PhotosUploadBridge.setEnabled(enabled, preventsExpensiveNetworkAccess: options?.preventsExpensiveNetworkAccess ?? false)
    }
    AsyncFunction("writeHostCredentials") { (credentials: HostCredentialsRecord) in
      try PhotosUploadBridge.writeCredentials(credentials.contents())
    }
    AsyncFunction("clearHostCredentials") { () in try PhotosUploadBridge.clearCredentials() }
    AsyncFunction("photosUploadExtensionState") { () -> [String: Any] in PhotosUploadBridge.state() }
  }
}
