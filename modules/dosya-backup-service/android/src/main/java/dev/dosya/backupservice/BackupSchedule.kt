package dev.dosya.backupservice

import android.content.Context
import android.provider.MediaStore
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.Operation
import androidx.work.WorkManager
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

/**
 * What [BackupWorker] is enqueued with. Two unique works run the same worker:
 * [PERIODIC_WORK] on a delay, and [MEDIA_WORK] when photos or videos change.
 *
 * The saved constraints double as the on/off switch. They exist from the
 * first scheduleWorker until cancelWorker, and nothing here enqueues without
 * them: a worker that is just finishing or a reboot cannot bring back a backup
 * the user turned off.
 */
object BackupSchedule {
  const val PERIODIC_WORK = "dosya-backup-worker"
  const val MEDIA_WORK = "dosya-backup-media"

  const val KEY_SOURCE = "source"
  const val SOURCE_PERIODIC = "periodic"
  const val SOURCE_MEDIA = "media"
  const val SOURCE_BOOT = "boot"

  /** The next run after one on the charger, and after one on battery. */
  const val NEXT_RUN_CHARGING_MINUTES = 60L
  const val NEXT_RUN_BATTERY_MINUTES = 4 * 60L

  /** Leaves the phone alone while it is still starting up. */
  private const val BOOT_DELAY_MINUTES = 15L

  /** A burst of photos is one run: this long after the last of them, but at
   * most the second value after the first. */
  private const val MEDIA_SETTLE_SECONDS = 60L
  private const val MEDIA_MAX_DELAY_MINUTES = 10L

  private const val PREFS = "dosya-backup-worker"
  private const val PREF_CHARGING = "requiresCharging"
  private const val PREF_UNMETERED = "requiresUnmetered"
  private const val PREF_BATTERY_NOT_LOW = "requiresBatteryNotLow"

  data class Limits(val requiresCharging: Boolean, val requiresUnmetered: Boolean, val requiresBatteryNotLow: Boolean)

  /** Held over "read the saved limits, then enqueue" and "forget them, then
   * cancel", so an enqueue cannot land after the cancel. */
  private val lock = Any()

  fun isOn(context: Context): Boolean = synchronized(lock) { saved(context) != null }

  /** From JS: saves the limits and enqueues, keeping work already enqueued or running. */
  fun schedule(context: Context, limits: Limits, delayMinutes: Long): Operation = synchronized(lock) {
    // commit, not apply: the process may be gone before an apply is written.
    prefs(context).edit()
      .putBoolean(PREF_CHARGING, limits.requiresCharging)
      .putBoolean(PREF_UNMETERED, limits.requiresUnmetered)
      .putBoolean(PREF_BATTERY_NOT_LOW, limits.requiresBatteryNotLow)
      .commit()
    enqueuePeriodic(context, limits, SOURCE_PERIODIC, delayMinutes, ExistingWorkPolicy.KEEP)
  }

  /** From JS: arms the new-photo trigger. Null when the worker is not scheduled. */
  fun armMedia(context: Context): Operation? = synchronized(lock) {
    val limits = saved(context) ?: return@synchronized null
    enqueueMedia(context, limits, ExistingWorkPolicy.KEEP)
  }

  /** From the boot receiver. Null when the worker is not scheduled. */
  fun scheduleAfterBoot(context: Context): Operation? = synchronized(lock) {
    val limits = saved(context) ?: return@synchronized null
    enqueuePeriodic(context, limits, SOURCE_BOOT, BOOT_DELAY_MINUTES, ExistingWorkPolicy.KEEP)
  }

  /**
   * From a finishing run. The work that ran is still RUNNING here, so its own
   * next run is appended; the other work is only filled in if it is missing.
   */
  fun scheduleNext(context: Context, ranFrom: String, delayMinutes: Long): List<Operation> = synchronized(lock) {
    val limits = saved(context) ?: return@synchronized emptyList()
    val fromMedia = ranFrom == SOURCE_MEDIA
    listOf(
      enqueuePeriodic(
        context,
        limits,
        SOURCE_PERIODIC,
        delayMinutes,
        if (fromMedia) ExistingWorkPolicy.KEEP else ExistingWorkPolicy.APPEND_OR_REPLACE,
      ),
      enqueueMedia(
        context,
        limits,
        if (fromMedia) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP,
      ),
    )
  }

  fun cancel(context: Context): List<Operation> = synchronized(lock) {
    prefs(context).edit().clear().commit()
    val manager = WorkManager.getInstance(context)
    listOf(manager.cancelUniqueWork(PERIODIC_WORK), manager.cancelUniqueWork(MEDIA_WORK))
  }

  private fun enqueuePeriodic(
    context: Context,
    limits: Limits,
    source: String,
    delayMinutes: Long,
    policy: ExistingWorkPolicy,
  ): Operation {
    val request = request(source, constraints(limits).build(), delayMinutes)
    return WorkManager.getInstance(context).enqueueUniqueWork(PERIODIC_WORK, policy, request)
  }

  /** A content trigger fires once and cannot be periodic, so every run arms the next. */
  private fun enqueueMedia(context: Context, limits: Limits, policy: ExistingWorkPolicy): Operation {
    val constraints = constraints(limits)
      .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
      .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
      .setTriggerContentUpdateDelay(MEDIA_SETTLE_SECONDS, TimeUnit.SECONDS)
      .setTriggerContentMaxDelay(MEDIA_MAX_DELAY_MINUTES, TimeUnit.MINUTES)
      .build()
    return WorkManager.getInstance(context)
      .enqueueUniqueWork(MEDIA_WORK, policy, request(SOURCE_MEDIA, constraints, 0L))
  }

  private fun constraints(limits: Limits): Constraints.Builder = Constraints.Builder()
    .setRequiresCharging(limits.requiresCharging)
    .setRequiresBatteryNotLow(limits.requiresBatteryNotLow)
    .setRequiredNetworkType(if (limits.requiresUnmetered) NetworkType.UNMETERED else NetworkType.CONNECTED)

  private fun request(source: String, constraints: Constraints, delayMinutes: Long): OneTimeWorkRequest =
    OneTimeWorkRequestBuilder<BackupWorker>()
      .setConstraints(constraints)
      .setInputData(workDataOf(KEY_SOURCE to source))
      .setInitialDelay(delayMinutes, TimeUnit.MINUTES)
      .build()

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun saved(context: Context): Limits? {
    val prefs = prefs(context)
    if (!prefs.contains(PREF_CHARGING)) return null
    return Limits(
      requiresCharging = prefs.getBoolean(PREF_CHARGING, true),
      requiresUnmetered = prefs.getBoolean(PREF_UNMETERED, true),
      requiresBatteryNotLow = prefs.getBoolean(PREF_BATTERY_NOT_LOW, true),
    )
  }
}
