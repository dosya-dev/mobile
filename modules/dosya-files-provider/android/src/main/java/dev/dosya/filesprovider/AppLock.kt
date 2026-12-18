package dev.dosya.filesprovider

import android.content.Context
import android.os.SystemClock
import org.json.JSONObject

/**
 * App lock (the PIN / fingerprint gate in the app) as the DocumentsProvider
 * sees it.
 *
 * The gate lives in the app's React tree; the provider answers the system
 * picker and other apps from binder threads, with its own linked session, and
 * kept listing, opening and deleting files while the app itself sat at its PIN
 * pad (bounty report 2026-12-11, the hole Strix F51 closed for CarPlay and
 * Siri).
 *
 * Nothing runs when "Lock after" runs out in the background, and the React
 * runtime may not be up at all when a picker calls in. So the app writes down
 * what it knows (src/filesProvider/appLock.ts, through `setAppLock`) and the
 * provider works out the answer from the clock on every call.
 */
data class AppLockRecord(
  /** A PIN (or the older biometric-only lock) is set. False = no App lock. */
  val enabled: Boolean,
  /** The gate is showing the app, not the PIN pad. */
  val open: Boolean,
  /** "Lock after", in milliseconds. */
  val lockAfterMs: Long,
  /** Wall clock (ms) at which the open app left the foreground; null while in front. */
  val awaySince: Long?,
  /** SystemClock.elapsedRealtime() when `awaySince` began, or when this was written if in front. */
  val stampedUptimeMs: Long,
) {
  fun isLocked(nowMs: Long, uptimeMs: Long): Boolean {
    if (!enabled) return false
    if (!open) return true
    // The phone restarted since the app wrote this; its next launch is a cold
    // start, which always locks.
    if (uptimeMs < stampedUptimeMs) return true
    val since = awaySince ?: return false
    val away = nowMs - since
    // Negative = the clock was set back; never let that skip the lock (as the gate).
    if (away < 0 || away >= lockAfterMs) return true
    // The wall clock can be set back by whoever holds the phone; this one cannot.
    return uptimeMs - stampedUptimeMs >= lockAfterMs
  }

  fun toJson(): String = JSONObject()
    .put("enabled", enabled)
    .put("open", open)
    .put("lockAfterMs", lockAfterMs)
    .put("awaySince", awaySince ?: JSONObject.NULL)
    .put("stampedUptimeMs", stampedUptimeMs)
    .toString()

  companion object {
    fun fromJson(json: String?): AppLockRecord? {
      if (json.isNullOrBlank()) return null
      return try {
        val o = JSONObject(json)
        AppLockRecord(
          enabled = o.getBoolean("enabled"),
          open = o.getBoolean("open"),
          lockAfterMs = o.getLong("lockAfterMs"),
          awaySince = if (o.isNull("awaySince")) null else o.getLong("awaySince"),
          stampedUptimeMs = o.getLong("stampedUptimeMs"),
        )
      } catch (_: Throwable) {
        null
      }
    }

    /**
     * The record for what JS just reported: {enabled, open, lockAfter (seconds),
     * awaySince (ms or null)}. The boot-clock stamp is taken here, and kept
     * from `previous` while the app is still away since the same moment, so
     * writing the record again does not restart that clock.
     */
    fun fromReport(json: String?, previous: AppLockRecord?, uptimeMs: Long): AppLockRecord? {
      if (json.isNullOrBlank()) return null
      return try {
        val o = JSONObject(json)
        val awaySince = if (o.isNull("awaySince")) null else o.getLong("awaySince")
        val keep = previous != null && awaySince != null && previous.awaySince == awaySince &&
          previous.stampedUptimeMs <= uptimeMs
        AppLockRecord(
          enabled = o.getBoolean("enabled"),
          open = o.getBoolean("open"),
          lockAfterMs = o.getLong("lockAfter") * 1000,
          awaySince = awaySince,
          stampedUptimeMs = if (keep) previous!!.stampedUptimeMs else uptimeMs,
        )
      } catch (_: Throwable) {
        null
      }
    }

    /**
     * Nothing stored = an app that never had a lock to report (or predates
     * this): open, exactly as before. Stored but unreadable fails closed.
     */
    fun isLocked(stored: String?, nowMs: Long, uptimeMs: Long): Boolean {
      if (stored == null) return false
      val record = fromJson(stored) ?: return true
      return record.isLocked(nowMs, uptimeMs)
    }
  }
}

/**
 * The record in plain SharedPreferences: it holds no secret, and the provider
 * and the module run in the same process.
 */
class AppLockState(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /**
   * True while the app's lock is holding dosya closed. Checked where a
   * provider call STARTS: an upload already running when "Lock after" runs out
   * finishes, like one the app itself started.
   */
  fun isLocked(): Boolean =
    AppLockRecord.isLocked(prefs.getString(KEY, null), System.currentTimeMillis(), SystemClock.elapsedRealtime())

  /** Stores what JS reported. Returns locked (before, after) so the caller can tell pickers to look again. */
  fun update(reportJson: String): Pair<Boolean, Boolean> {
    val now = System.currentTimeMillis()
    val uptime = SystemClock.elapsedRealtime()
    val stored = prefs.getString(KEY, null)
    val before = AppLockRecord.isLocked(stored, now, uptime)
    val next = AppLockRecord.fromReport(reportJson, AppLockRecord.fromJson(stored), uptime)
      ?: throw IllegalArgumentException("App lock JSON is incomplete")
    // commit, not apply: the provider may be asked on a binder thread right away.
    prefs.edit().putString(KEY, next.toJson()).commit()
    return before to next.isLocked(now, uptime)
  }

  companion object {
    private const val PREFS = "dosya.filesprovider.applock"
    private const val KEY = "state"
  }
}

/** The app's lock is closed; the user has to open dosya and pass it. */
class AppLockedException : Exception("app locked")
