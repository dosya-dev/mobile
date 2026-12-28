package dev.dosya.backupservice

/** Whether a run has to load JS after the native pass. */
internal object JsDue {
  /** JS_WINDOW_MAX_AGE_MS in src/backup/ledger.ts: the full look through the library is JS's alone. */
  const val MAX_AGE_MS = 24 * 60 * 60_000L

  data class Facts(
    val now: Long,
    /** When JS last had a window, null when never. */
    val lastJsWindowAt: Long?,
    val requested: Boolean,
    /** The pass sent, found, charged or put off at least one file. */
    val didWork: Boolean,
    /** Pending rows that could go now. */
    val plannable: Int,
    /** The pass ended because JS wanted the ledger. */
    val handedOver: Boolean = false,
  )

  /** Why, for the log, or null when it is not. */
  fun reason(f: Facts): String? = when {
    // Outside the range on both sides: the clock may have been set back.
    f.lastJsWindowAt == null || f.now - f.lastJsWindowAt !in 0..MAX_AGE_MS -> "daily"
    f.requested -> "requested"
    f.handedOver && f.plannable > 0 -> "handed-over"
    !f.didWork && f.plannable > 0 -> "nothing-moved"
    else -> null
  }
}
