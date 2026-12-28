package dev.dosya.backupservice

/** `wait` costs the row nothing, `charge` costs it an attempt, `fatal` is a no that no retry changes. */
internal enum class Verdict { WAIT, CHARGE, FATAL }

/** Which step failed. */
internal enum class Source { PUT, COMPLETE, INIT, STAGE, RESIGN }

internal data class Outcome(val verdict: Verdict, val reason: String, val holdMs: Long? = null)

/**
 * The worker's half of classifyOutcome in src/backup/transport/outcomes.ts:
 * the same answers for the same failures, or a row would be charged by one
 * side for what the other waits through. OutcomesTest has the table.
 */
internal object Outcomes {
  const val SERVER_ERROR_HOLD_MS = 15 * 60_000L
  const val DEFAULT_BUSY_HOLD_MS = 60_000L

  const val WRITES_PAUSED_CODE = "writes_paused"
  const val WRITES_PAUSED_MARKER = "dosya_writes_paused"
  const val COMPLETED_CODE = "completed"
  const val EXPIRED_LINK_STATUS = 403

  private const val TASK_MISSING = "task missing after relaunch"

  val FATAL_CODES = listOf(
    "quota_exceeded", "quota", "storage_limit", "not_a_member", "upload_permission", "forbidden", "file_too_large", "forbidden_type",
  )
  val FATAL_PATTERNS = listOf(
    "storage limit", "quota", "not a member", "upload permission", "too large", "forbidden", "file type", "not allowed",
  )
  val PLATFORM_PATTERNS = listOf(
    TASK_MISSING, "job missing after relaunch", "http 403", "http 0", "timed out", "timeout", "network", "nsurlerror",
    "cancelled", "canceled", "connection", "not_found", "not_pending", "could not start the upload",
    "another upload just filled the remaining space - try again.", "storage is temporarily busy - try again in a moment.",
  )

  /** WORKSPACE_CODES in outcomes.ts: only these stop the workspace's other files too. */
  val BLOCK_CODES = listOf("quota_exceeded", "quota", "storage_limit", "not_a_member", "upload_permission")

  /** FATAL_MARKERS in src/upload/controller.ts: the same, from a server that gave no code. */
  private val BLOCK_MARKERS = listOf("storage limit", "not a member", "upload permission")

  private val STAGE_WAIT = listOf("deadline", "network_required", "busy", "budget", "nospace")
  private val HTTP_5XX = Regex("""\bhttp 5\d\d\b""")

  fun blocksWorkspace(code: String?, message: String?): Boolean =
    lower(code) in BLOCK_CODES || includesAny(lower(message), BLOCK_MARKERS)

  fun classify(
    source: Source,
    code: String? = null,
    status: Int? = null,
    message: String? = null,
    retryAfterS: Double? = null,
  ): Outcome {
    val text = lower(message)
    val lowCode = lower(code)
    val busyHold = hold(retryAfterS, DEFAULT_BUSY_HOLD_MS)

    if (code == WRITES_PAUSED_CODE || (message ?: "").contains(WRITES_PAUSED_MARKER)) {
      return Outcome(Verdict.WAIT, "writes_paused", busyHold)
    }
    if (lowCode == COMPLETED_CODE) return Outcome(Verdict.CHARGE, "completed_elsewhere")
    // Read before the fatal words, which are about our own API's answers: here
    // it is storage saying that the link ran out.
    if (source == Source.PUT && (status == EXPIRED_LINK_STATUS || text.contains("http 403"))) {
      return Outcome(Verdict.WAIT, "expired_link")
    }
    if (source != Source.PUT && (lowCode in FATAL_CODES || includesAny(text, FATAL_PATTERNS))) {
      return Outcome(Verdict.FATAL, lowCode.ifEmpty { "refused" })
    }

    when (source) {
      Source.STAGE -> {
        val reason = lowCode.ifEmpty { text }
        return Outcome(if (reason in STAGE_WAIT) Verdict.WAIT else Verdict.CHARGE, reason.ifEmpty { "unknown" })
      }
      Source.COMPLETE -> when (lowCode) {
        "not_found", "not_pending" -> return Outcome(Verdict.WAIT, "reopen")
        "busy" -> return Outcome(Verdict.WAIT, "busy", busyHold)
        "not_uploaded" -> return Outcome(Verdict.WAIT, "not_uploaded")
      }
      Source.INIT -> {
        when (lowCode) {
          "busy" -> return Outcome(Verdict.WAIT, "busy", busyHold)
          "not_started", "race" -> return Outcome(Verdict.WAIT, lowCode)
        }
        // A refusal without a code is a fault of the server's, not the file's.
        if (lowCode.isEmpty() && status == null) return Outcome(Verdict.WAIT, "refusal")
      }
      Source.RESIGN -> {
        when (lowCode) {
          "not_found", "not_pending", "expired" -> return Outcome(Verdict.WAIT, "reopen")
          "not_started", "busy" -> return Outcome(Verdict.WAIT, "busy", busyHold)
        }
        if (status == null) return Outcome(Verdict.WAIT, "reopen")
      }
      Source.PUT -> Unit
    }

    if (status == 0) return Outcome(Verdict.WAIT, "no_answer")
    if (status != null && status >= 500) {
      return Outcome(Verdict.WAIT, "server_error", if (status == 503) hold(retryAfterS, SERVER_ERROR_HOLD_MS) else SERVER_ERROR_HOLD_MS)
    }
    if (text.contains(TASK_MISSING)) return Outcome(Verdict.WAIT, "task_missing")
    if (includesAny(text, PLATFORM_PATTERNS)) {
      if (text.contains("http 403")) return Outcome(Verdict.WAIT, "expired_link")
      if (HTTP_5XX.containsMatchIn(text)) return Outcome(Verdict.WAIT, "server_error", SERVER_ERROR_HOLD_MS)
      return Outcome(Verdict.WAIT, "transport")
    }
    if (HTTP_5XX.containsMatchIn(text)) return Outcome(Verdict.WAIT, "server_error", SERVER_ERROR_HOLD_MS)
    return Outcome(Verdict.CHARGE, lowCode.ifEmpty { "unknown" })
  }

  private fun lower(s: String?): String = (s ?: "").lowercase()

  private fun includesAny(text: String, patterns: List<String>): Boolean = text.isNotEmpty() && patterns.any { text.contains(it) }

  private fun hold(retryAfterS: Double?, fallbackMs: Long): Long =
    if (retryAfterS != null && retryAfterS.isFinite() && retryAfterS > 0) (retryAfterS * 1000).toLong() else fallbackMs
}
