package dev.dosya.backupservice

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * After a restart, puts the backup worker back if it is missing. It only
 * enqueues: Android does not let a boot broadcast start a data sync service,
 * and nothing here needs one.
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return
    val pending = goAsync()
    try {
      val operation = BackupSchedule.scheduleAfterBoot(context.applicationContext)
      if (operation == null) {
        pending.finish()
      } else {
        // The process may be gone once the broadcast is finished.
        operation.result.addListener({ pending.finish() }, { it.run() })
      }
    } catch (t: Throwable) {
      Log.w(TAG, "enqueue after boot failed", t)
      pending.finish()
    }
  }

  private companion object {
    const val TAG = "DosyaBackupWork"
  }
}
