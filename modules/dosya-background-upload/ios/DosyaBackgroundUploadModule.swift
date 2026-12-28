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
    Events("onJobFinished", "onProgress")

    OnCreate {
      BackgroundUploadSession.shared.onJobFinished = { [weak self] payload in self?.sendEvent("onJobFinished", payload) }
      BackgroundUploadSession.shared.onProgress = { [weak self] payload in self?.sendEvent("onProgress", payload) }
      _ = BackgroundUploadSession.shared.session
      // Rows left running by a reboot or a force quit have no task behind them
      // any more; fail them so drain surfaces them and their staged files stop
      // holding the budget. Not before first unlock: the job file cannot be
      // read then, and the task listing may not be complete either.
      BackgroundUploadSession.shared.reconcileWhenUnlocked()
    }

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
  }
}
