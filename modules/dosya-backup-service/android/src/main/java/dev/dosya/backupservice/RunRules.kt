package dev.dosya.backupservice

/** The phone as a run finds it. */
internal data class PhoneState(
  /** There is a network at all. */
  val connected: Boolean,
  /** On Wi-Fi, as expo-network calls it. A VPN over Wi-Fi is on Wi-Fi. */
  val onWifi: Boolean,
  val metered: Boolean,
  /** A cable is in. */
  val pluggedIn: Boolean,
  /** 0..100 */
  val batteryPercent: Int,
  /** isPhoneHot in the app: severe or worse. */
  val hot: Boolean,
)

/**
 * The user's rules for a backup, as policy.ts has them, and the phone's heat.
 * The work may have been enqueued under earlier settings, and WorkManager
 * knows networks as metered or not, not as Wi-Fi.
 */
internal object RunRules {
  /** shouldRunBackup. */
  fun mayStart(config: WorkerConfig, phone: PhoneState): Boolean =
    mayGoOn(config, phone) && (phone.pluggedIn || phone.batteryPercent >= config.minBatteryPercent)

  /** backupHoldReason: the battery level only decides about a start. */
  fun mayGoOn(config: WorkerConfig, phone: PhoneState): Boolean {
    if (!phone.connected || phone.hot) return false
    if (config.requiresUnmetered && (!phone.onWifi || phone.metered)) return false
    return phone.pluggedIn || !config.requiresCharging
  }
}
