package dev.dosya.backupservice

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Gives [NativePass] the phone: the stored config, the ledger file, the photo
 * library, the network. Whatever is missing leaves the run to JS, as every
 * run was before there was a native pass.
 */
internal class NativeRun(private val context: Context) {

  suspend fun run(deadline: Long, earlyDeadline: Long): PassResult = withContext(Dispatchers.IO) {
    val vault = WorkerConfigStore.vault(context)
    val config = vault.read() ?: return@withContext leave("no-config")
    if (config.session == null) return@withContext leave("no-session")
    val media = MediaStoreSource(context)
    if (!media.canReadAll(config.filters.mediaTypes)) return@withContext leave("no-photo-access")

    val gate = LedgerGate.shared
    val hostUp = { BackupHost.isUp(context) }
    val stop = CompletableDeferred<Unit>()
    var missing = false
    val db = gate.open(hostUp, { stop.complete(Unit) }) {
      // Even without a file the gate counts as open, until the finally below.
      AndroidSqlDb.open(config.ledgerPath) ?: NoDb.also { missing = true }
    } ?: return@withContext leave("js-host-up")
    try {
      if (missing) return@withContext leave("no-ledger")
      val ledger = SqlLedger(db, config.workspaceId)
      if (!ledger.ready()) return@withContext leave("ledger-not-ready")
      NativePass(
        ledger,
        WorkerApi(vault, config),
        media,
        config,
        allowed = { RunRules.mayStart(config, phone()) },
        mayGoOn = { gate.free(hostUp) },
        stillAllowed = { RunRules.mayGoOn(config, phone()) },
        log = { what, e -> Log.w(TAG, what, e) },
      ).run(stop, deadline, earlyDeadline)
    } finally {
      // Nothing in between may be skipped: JS waits for this.
      try {
        db.close()
      } finally {
        gate.closed()
      }
    }
  }

  private fun leave(why: String) = PassResult(why, null, "skipped")

  /** Everything the rules look at, read now. */
  private fun phone(): PhoneState {
    val networks = context.getSystemService(ConnectivityManager::class.java)
    val network = networks?.activeNetwork
    val transports = network?.let { networks.getNetworkCapabilities(it) }
    val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, 0) ?: 0
    return PhoneState(
      connected = network != null,
      onWifi = transports != null && !transports.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
        (transports.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || transports.hasTransport(NetworkCapabilities.TRANSPORT_WIFI_AWARE)),
      metered = networks?.isActiveNetworkMetered ?: true,
      pluggedIn = BackupWorker.isPluggedIn(context),
      batteryPercent = if (battery != null && scale > 0) battery.getIntExtra(BatteryManager.EXTRA_LEVEL, 0) * 100 / scale else 0,
      hot = isHot(),
    )
  }

  private fun isHot(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
    val power = context.getSystemService(PowerManager::class.java) ?: return false
    return power.currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE
  }

  private object NoDb : SqlDb {
    override fun query(sql: String, vararg args: Any): List<List<Any?>> = emptyList()
    override fun change(sql: String, vararg args: Any?): Int = 0
    override fun <T> transaction(body: () -> T): T = body()
    override fun close() = Unit
  }

  private companion object {
    const val TAG = "DosyaBackupWork"
  }
}
