package dev.dosya.backupservice

import android.app.ForegroundServiceStartNotAllowedException
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.util.Log
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** ScheduleWorkerOptions in index.ts. */
class ScheduleWorkerOptions : Record {
  @Field val requiresCharging: Boolean = false
  @Field val requiresUnmetered: Boolean = true
  @Field val requiresBatteryNotLow: Boolean = true
  @Field val initialDelayMinutes: Double = 0.0
}

/**
 * Start/update/stop the backup foreground service from the JS engine, and
 * schedule the worker that backs up with the app closed (see BackupWorker and
 * index.ts).
 *
 * JS treats this module as optional (see src/backup/foregroundService.ts): it is
 * absent in Expo Go and on iOS, and every call is best-effort. A backup must
 * never fail because a notification could not be shown.
 */
class DosyaBackupServiceModule : Module() {

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  // Whether WE believe the service is running. The engine's settle callbacks
  // fire stop once per drained item (a dozen within 300ms in the logs); only
  // the first needs to reach the service, and a stop with no preceding start
  // must not flash the service into existence just to tear it down.
  @Volatile private var started = false

  @Volatile private var destroyed = false

  /** For ledgerHandoff: scheduleWorker blocks the queue the others share. */
  private val handoffs = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  override fun definition() = ModuleDefinition {
    Name("DosyaBackupService")

    Events(BackupWindows.WINDOW_EVENT)

    OnCreate {
      // JS is starting and will want the ledger: a run that has it ends now
      // rather than when JS asks.
      LedgerGate.shared.stopRun()
      BackupWindows.attach(this@DosyaBackupServiceModule) { name, body -> sendEvent(name, body) }
    }

    OnDestroy {
      BackupWindows.detach(this@DosyaBackupServiceModule)
      destroyed = true
      LedgerGate.shared.giveBack(this@DosyaBackupServiceModule)
    }

    OnStartObserving(BackupWindows.WINDOW_EVENT) {
      BackupWindows.startListening(this@DosyaBackupServiceModule)
    }

    OnStopObserving(BackupWindows.WINDOW_EVENT) {
      BackupWindows.stopListening(this@DosyaBackupServiceModule)
    }

    AsyncFunction("scheduleWorker") { opts: ScheduleWorkerOptions ->
      val limits = BackupSchedule.Limits(opts.requiresCharging, opts.requiresUnmetered, opts.requiresBatteryNotLow)
      try {
        val delayMinutes = opts.initialDelayMinutes.toLong().coerceAtLeast(0L)
        BackupSchedule.schedule(context.applicationContext, limits, delayMinutes).result.get()
        true
      } catch (e: Exception) {
        Log.w(WORK_TAG, "worker not enqueued", e)
        false
      }
    }

    AsyncFunction("cancelWorker") {
      for (operation in BackupSchedule.cancel(context.applicationContext)) operation.result.get()
    }

    AsyncFunction("armMediaTrigger") {
      try {
        val operation = BackupSchedule.armMedia(context.applicationContext)
        operation?.result?.get()
        operation != null
      } catch (e: Exception) {
        Log.w(WORK_TAG, "media trigger not armed", e)
        false
      }
    }

    AsyncFunction("setWorkerConfig") { json: String ->
      WorkerConfigStore.vault(context).set(json)
    }

    AsyncFunction("clearWorkerConfig") {
      LedgerGate.shared.stopRun()
      WorkerConfigStore.vault(context).clear()
    }

    Function("workerConfigPresent") { WorkerConfigStore.vault(context).read() != null }

    AsyncFunction("workerSessionState") {
      val state = WorkerConfigStore.vault(context).sessionState()
      mapOf("present" to state.present, "endedAt" to state.endedAt?.toDouble())
    }

    val handoff = AsyncFunction("ledgerHandoff") Coroutine { ->
      LedgerGate.shared.take(this@DosyaBackupServiceModule) { destroyed }
    }
    handoff.runOnQueue(handoffs)

    Function("workerWindowRemainingMs") { BackupWindows.remainingMs() }

    Function("isPluggedIn") { BackupWorker.isPluggedIn(context) }

    Function("workerWindowDone") { result: String ->
      BackupWindows.end(if (result == "retry") BackupWindows.End.RETRY else BackupWindows.End.OK)
    }

    Function("start") { text: String ->
      Log.i(BackupForegroundService.TAG, "module.start called at=${SystemClock.elapsedRealtime()}")
      // Foreground only. The service exists to keep a USER-INITIATED backup
      // alive when the screen locks - a start that always happens with the app
      // in the foreground. The headless background task also reaches this call,
      // and a background startForegroundService() is illegal on Android 12+:
      // ForegroundServiceStartNotAllowedException killed the app in a
      // keeps-stopping loop at boot (dropbox, 13:52/13:55). The background
      // task's work continues fine without the notification.
      if (appContext.currentActivity == null) {
        Log.i(BackupForegroundService.TAG, "module.start skipped: app not in foreground")
        return@Function false
      }
      val intent = Intent(context, BackupForegroundService::class.java).apply {
        putExtra(BackupForegroundService.EXTRA_TEXT, text)
        putExtra(BackupForegroundService.EXTRA_PERCENT, -1)
      }
      // started flips only once the system accepted the start: a refused
      // start must not leave a later stop() poking a service that never ran,
      // nor let update() post a notification nothing will take down.
      try {
        startCompat(intent)
        started = true
        Log.i(BackupForegroundService.TAG, "module.start dispatched at=${SystemClock.elapsedRealtime()}")
        true
      } catch (e: IllegalStateException) {
        // Android 12+ throws ForegroundServiceStartNotAllowedException (an
        // IllegalStateException) when the app slipped into the background
        // between the activity check and the start; older releases throw a
        // plain IllegalStateException for a background start.
        val notAllowed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
          e is ForegroundServiceStartNotAllowedException
        Log.w(BackupForegroundService.TAG, "module.start refused (notAllowed=$notAllowed)", e)
        false
      } catch (e: RuntimeException) {
        Log.w(BackupForegroundService.TAG, "module.start failed", e)
        false
      }
    }

    Function("update") { text: String, percent: Int ->
      // Updating the notification directly rather than restarting the service:
      // re-issuing startForegroundService for every progress tick is wasteful
      // and can trip Android's start-rate limits on long runs.
      Log.i(BackupForegroundService.TAG, "module.update called at=${SystemClock.elapsedRealtime()} pct=$percent")
      // Only while the service runs. Without it the notification would belong
      // to nobody: no service to remove it when the run ends, so it would
      // sit in the shade for good (a headless run reaches this call too).
      if (!started) {
        Log.i(BackupForegroundService.TAG, "module.update skipped: service not started")
        return@Function
      }
      BackupForegroundService.ensureChannel(context)
      val manager = context.getSystemService(NotificationManager::class.java)
      manager?.notify(
        BackupForegroundService.NOTIFICATION_ID,
        BackupForegroundService.buildNotification(context, text, percent),
      )
    }

    Function("stop") {
      Log.i(BackupForegroundService.TAG, "module.stop called at=${SystemClock.elapsedRealtime()}")
      // Through the START path, as an intent, never bare stopService(): a
      // stopService() racing a pending startForegroundService() destroyed the
      // service before it could call startForeground(), and Android answers an
      // unmet foreground promise by killing the entire app ten seconds later
      // (ForegroundServiceDidNotStartInTimeException). Routed as an intent,
      // the stop is serialized through onStartCommand AFTER the promise is met.
      if (started) {
        started = false
        val intent = Intent(context, BackupForegroundService::class.java).apply {
          action = BackupForegroundService.ACTION_STOP
        }
        // Plain startService: no foreground promise attaches to it, ever. If
        // the app has slipped into the background and the service is not
        // running, it throws synchronously - then bare stopService() is safe
        // precisely BECAUSE nothing in this module uses
        // startForegroundService anymore: there is no pending promise for a
        // stop to orphan.
        try {
          context.startService(intent)
        } catch (t: Throwable) {
          Log.w(BackupForegroundService.TAG, "startService for stop refused; stopping directly", t)
          context.stopService(Intent(context, BackupForegroundService::class.java))
        }
      }
      // The service removes its own notification when it stops; this clears
      // one that outlived it (posted by update() from an earlier process).
      // Cancelling an active foreground notification is a harmless no-op.
      try {
        context.getSystemService(NotificationManager::class.java)
          ?.cancel(BackupForegroundService.NOTIFICATION_ID)
      } catch (t: Throwable) {
        Log.w(BackupForegroundService.TAG, "notification cancel failed", t)
      }
    }
  }

  /**
   * Plain startService, deliberately NOT startForegroundService: the latter
   * attaches a 10-second "must call startForeground" promise that has produced
   * two distinct app-killing exceptions here (DidNotStartInTime when the main
   * thread stalled past the deadline; StartNotAllowed on background
   * re-delivery after a kill). From the foreground - the only state start is
   * called in - startService plus the service's own startForeground is fully
   * legal and carries no deadline at all.
   */
  private fun startCompat(intent: Intent) {
    BackupForegroundService.ensureChannel(context)
    context.startService(intent)
  }

  private companion object {
    const val WORK_TAG = "DosyaBackupWork"
  }
}
