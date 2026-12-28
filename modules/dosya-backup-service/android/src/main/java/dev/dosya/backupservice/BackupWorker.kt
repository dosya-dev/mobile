package dev.dosya.backupservice

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Backs up with the app closed. One run is one window. The worker first does
 * what it can by itself ([NativeRun]). When JS is needed the JS host is loaded
 * in this process ([BackupHost]), JS gets the rest of the window
 * ([BackupWindows]), and the run ends when JS says so or at
 * [RunPlan.CAP_MS]. Every run then enqueues the next ([BackupSchedule]).
 *
 * Never starts a service, foreground or not: the foreground service belongs
 * to a backup the user can see running.
 *
 * Always succeeds, except when WorkManager stops it: a failed run would fail
 * the run appended to it.
 */
class BackupWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

  override suspend fun doWork(): Result {
    if (!BackupSchedule.isOn(applicationContext)) return Result.success()
    val source = inputData.getString(BackupSchedule.KEY_SOURCE) ?: BackupSchedule.SOURCE_PERIODIC

    // In front, the app backs up by itself. The schedule still has to go on:
    // JS may never get another chance to enqueue.
    if (inForeground()) {
      Log.i(TAG, "skipped: app in the foreground source=$source")
    } else if (running.tryLock()) {
      try {
        runWindow(source)
      } catch (e: CancellationException) {
        // Constraints lost, quota used up, or cancelWorker. WorkManager runs
        // the same work again itself in the first two cases.
        throw e
      } catch (t: Throwable) {
        Log.w(TAG, "run failed source=$source", t)
      } finally {
        running.unlock()
      }
    } else {
      // The new-photo work and the periodic one came due together.
      Log.i(TAG, "skipped: another run has the window source=$source")
    }

    scheduleNext(source)
    return Result.success()
  }

  private suspend fun runWindow(source: String) {
    val plan = RunPlan(System.currentTimeMillis(), isPluggedIn(applicationContext))
    val native = nativePass(plan, source)
    if (native.js == null) {
      Log.i(TAG, "JS not loaded: nothing for it source=$source")
      return
    }
    val report = native.report
    if (report != null) {
      // Opened while the pass was running: the app is up and backs up by itself.
      if (inForeground()) {
        Log.i(TAG, "JS window skipped: app in the foreground source=$source")
        return
      }
      if (!plan.leavesTimeForJs(System.currentTimeMillis())) {
        Log.i(TAG, "JS window left to a later run: no time why=${native.js} source=$source")
        return
      }
    }
    Log.i(TAG, "JS window why=${native.js} source=$source")
    jsWindow(source, plan.windowEnd, plan.startedAt + RunPlan.CAP_MS - System.currentTimeMillis(), report)
  }

  /** A pass that breaks costs the run nothing but the pass. */
  private suspend fun nativePass(plan: RunPlan, source: String): PassResult {
    val result = try {
      NativeRun(applicationContext).run(plan.nativeDeadline, plan.earlyDeadline)
    } catch (e: CancellationException) {
      throw e
    } catch (t: Throwable) {
      Log.w(TAG, "native pass failed source=$source", t)
      PassResult("native-pass-failed", null, "failed")
    }
    Log.i(TAG, "native pass outcome=${result.outcome} report=${result.report} source=$source")
    return result
  }

  private suspend fun jsWindow(source: String, deadlineMs: Long, capMs: Long, report: NativePassReport?) {
    val ended = BackupWindows.open(deadlineMs, isPluggedIn(applicationContext), source, report?.toMap())
    val host = BackupHost(applicationContext)
    try {
      val how = withTimeoutOrNull(capMs) { hostWindow(host, ended) } ?: BackupWindows.End.ENDED_HERE
      Log.i(TAG, "window ended how=$how source=$source")
    } finally {
      withContext(NonCancellable) {
        val stopped = isStopped && BackupWindows.seen()
        // workerWindowRemainingMs reads -1 from here on.
        BackupWindows.end(BackupWindows.End.ENDED_HERE)
        // JS had more of its window left: time for its last ledger writes.
        if (stopped) delay(STOPPED_GRACE_MS)
        try {
          host.stop()
        } catch (t: Throwable) {
          Log.w(TAG, "host stop failed", t)
        }
      }
    }
  }

  /** Loads the host and waits for the end of the window; null when JS never took it. */
  private suspend fun hostWindow(host: BackupHost, ended: Deferred<BackupWindows.End>): BackupWindows.End? =
    coroutineScope {
      // Beside the wait, not before it: a host that is already up can end the
      // window at once, and one that fails to load never answers.
      val start = async { host.start() }
      try {
        val early = withTimeoutOrNull(UNSEEN_MS) { ended.await() }
        if (early == null && !BackupWindows.seen()) {
          Log.w(TAG, "no JS listener after ${UNSEEN_MS}ms")
          null
        } else {
          early ?: ended.await()
        }
      } finally {
        start.cancel()
      }
    }

  /** Waited for: the process may be gone as soon as the run has ended. */
  private suspend fun scheduleNext(source: String) = withContext(Dispatchers.IO) {
    try {
      val delayMinutes = if (isPluggedIn(applicationContext)) {
        BackupSchedule.NEXT_RUN_CHARGING_MINUTES
      } else {
        BackupSchedule.NEXT_RUN_BATTERY_MINUTES
      }
      for (operation in BackupSchedule.scheduleNext(applicationContext, source, delayMinutes)) operation.result.get()
    } catch (e: CancellationException) {
      throw e
    } catch (t: Throwable) {
      Log.e(TAG, "next run not enqueued", t)
    }
  }

  private fun inForeground(): Boolean =
    ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

  companion object {
    private const val TAG = "DosyaBackupWork"

    /** A cold start on a slow phone takes some 20 s. Past this nobody is
     * going to listen, and waiting on would only use up the app's job quota. */
    private const val UNSEEN_MS = 2 * 60_000L

    private const val STOPPED_GRACE_MS = 3_000L

    /** Held from opening the window until the host is gone. */
    private val running = Mutex()

    /** A cable is in, whether or not the battery is taking the charge. */
    fun isPluggedIn(context: Context): Boolean {
      val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return false
      return battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
    }
  }
}
