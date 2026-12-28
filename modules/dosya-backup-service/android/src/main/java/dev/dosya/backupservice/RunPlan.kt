package dev.dosya.backupservice

/**
 * How long a run may take, from when it started. Plugged in, all of the
 * window WorkManager gives. On battery the native pass and JS share the few
 * minutes JS alone used to have.
 */
internal data class RunPlan(val startedAt: Long, val pluggedIn: Boolean) {
  /** When the native pass ends, with nothing left for JS. */
  val nativeDeadline: Long

  /** When it ends with JS already known to be needed. */
  val earlyDeadline: Long

  /** What JS is told: up to when WorkManager leaves it alone. JS ends earlier by itself on battery. */
  val windowEnd: Long = startedAt + WINDOW_MS

  private val workEnd: Long = if (pluggedIn) windowEnd else startedAt + BATTERY_MS

  init {
    nativeDeadline = if (pluggedIn) workEnd - NATIVE_MARGIN_MS else workEnd
    earlyDeadline = startedAt + (workEnd - startedAt) / 2
  }

  /** Below [MIN_JS_MS] JS would hardly have started before its time was up. */
  fun leavesTimeForJs(now: Long): Boolean = workEnd - now >= MIN_JS_MS

  companion object {
    /** WorkManager stops a run at 10 min; this leaves time to end it properly. */
    const val CAP_MS = 9 * 60_000L

    /** What JS is told it has: the rest up to [CAP_MS] is for its last writes. */
    const val WINDOW_MS = CAP_MS - 30_000L

    /** WORKER_BUDGET_BATTERY_MS in src/backup/background.ts. */
    const val BATTERY_MS = 4 * 60_000L

    /** The native pass ends this long before the window does. */
    const val NATIVE_MARGIN_MS = 60_000L

    const val MIN_JS_MS = 90_000L
  }
}
