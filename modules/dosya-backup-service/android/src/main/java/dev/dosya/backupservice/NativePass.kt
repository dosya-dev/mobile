package dev.dosya.backupservice

import kotlinx.coroutines.Deferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** NativePassReport in index.ts. */
internal data class NativePassReport(
  val uploaded: Int,
  val deduped: Int,
  val failed: Int,
  val waited: Int,
  val discovered: Int,
  val ms: Long,
) {
  fun toMap(): Map<String, Any> = mapOf(
    "uploaded" to uploaded,
    "deduped" to deduped,
    "failed" to failed,
    "waited" to waited,
    "discovered" to discovered,
    "ms" to ms.toDouble(),
  )
}

/** [js]: why the run has to load JS, null when it does not. [report]: null when there was no pass. */
internal data class PassResult(val js: String?, val report: NativePassReport?, val outcome: String)

/**
 * The part of a run that needs no JS: finds new photos and videos and sends
 * what is pending, then says whether JS has to look at anything. The caller
 * has the ledger open and closes it; nothing here is left running, or leased,
 * when [run] returns or throws.
 */
internal class NativePass(
  private val ledger: SqlLedger,
  private val api: WorkerApi,
  private val media: MediaSource,
  private val config: WorkerConfig,
  /** The user's rules for a run (policy.ts) are met. */
  private val allowed: () -> Boolean,
  /** No JS host has appeared. */
  private val mayGoOn: () -> Boolean,
  /** The rules a run that has begun still has to keep. */
  private val stillAllowed: () -> Boolean,
  private val log: (String, Throwable?) -> Unit,
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val counts = PassCounts()

  /**
   * [stop] completes when JS wants the ledger or the config was taken away.
   * [deadline] is when to end; [earlyDeadline] when JS is already known to be
   * needed, so that it gets its part of the run: a long backlog would
   * otherwise keep it out night after night.
   */
  suspend fun run(stop: Deferred<Unit>, deadline: Long, earlyDeadline: Long): PassResult {
    val startedAt = now()
    val heldUntil = ledger.state(SqlLedger.unavailableKey(config.workspaceId))?.toLongOrNull()
    if (heldUntil != null && heldUntil > startedAt) return PassResult("workspace-left-to-js", null, Uploader.UNAVAILABLE)
    if (!allowed()) return PassResult(jsDue(quiet = true), null, POLICY)

    val end = if (jsDue(quiet = true) != null) earlyDeadline else deadline
    var outcome = Uploader.STOPPED
    try {
      outcome = bounded(stop, end - startedAt) { work(end) }
    } finally {
      // Also when WorkManager stopped the run. Nothing here suspends.
      finish(startedAt, outcome)
    }
    val report = NativePassReport(
      counts.uploaded, counts.deduped, counts.failed, counts.waited, counts.discovered, now() - startedAt,
    )
    // Off Wi-Fi or unplugged half way is no reason for JS: it may not go on either.
    return PassResult(jsDue(quiet = outcome == POLICY, handedOver = outcome == Uploader.STOPPED), report, outcome)
  }

  private suspend fun work(end: Long) {
    val discovery = Discovery(ledger, media, config, now)
    counts.discovered = discovery.run()
    discovery.reopenFailed()
    val uploader = Uploader(
      ledger, api, media, Folders(ledger, api, config, now), config, counts,
      leaseUntil = end + LEASE_MARGIN_MS, now = now, mayGoOn = mayGoOn, stillAllowed = stillAllowed,
    )
    try {
      uploader.run()
      // Only once it has caught up: a backlog has the whole run to itself,
      // and the videos of its photos wait for JS's daily window at the latest.
      if (uploader.motionPhotos > 0) requestJs()
    } finally {
      if (uploader.needsJs) requestJs()
    }
  }

  /** Runs [body] until it ends, [stop] or the time; returns how it ended. */
  private suspend fun bounded(stop: Deferred<Unit>, ms: Long, body: suspend () -> Unit): String = coroutineScope {
    var ended: String? = null
    val work = launch { ended = outcomeOf(body) }
    val watch = launch {
      stop.await()
      work.cancel()
    }
    val inTime = withTimeoutOrNull(ms) { work.join() } != null
    watch.cancel()
    if (!inTime) work.cancelAndJoin()
    ended ?: if (inTime) Uploader.STOPPED else DEADLINE
  }

  private suspend fun outcomeOf(body: suspend () -> Unit): String = try {
    body()
    if (counts.planned == 0 && counts.discovered == 0) IDLE else RAN
  } catch (e: PassEnd) {
    if (e.needsJs) requestJs()
    if (e.handOver) ledger.setState(SqlLedger.unavailableKey(config.workspaceId), (now() + HAND_OVER_MS).toString())
    e.outcome
  } catch (_: SessionOverException) {
    requestJs()
    AUTH
  } catch (e: kotlinx.coroutines.CancellationException) {
    throw e
  } catch (e: Exception) {
    log("native pass failed", e)
    requestJs()
    Uploader.FAILED
  }

  private fun finish(startedAt: Long, outcome: String) {
    attempt("leases not released") { ledger.releaseAll() }
    attempt("request not saved") { if (ledger.countForJs(now()) > 0) requestJs() }
    attempt("run not recorded") {
      val at = now()
      ledger.recordRun(
        RunRow(
          config.workspaceName, counts.uploaded, counts.deduped, counts.skippedLarge, counts.failed,
          endedAt = at, windowMs = at - startedAt, planned = counts.planned, outcome = outcome,
        ),
      )
    }
  }

  /** [quiet]: leaves out whether the pass itself got anywhere. */
  private fun jsDue(quiet: Boolean, handedOver: Boolean = false): String? {
    val at = now()
    return JsDue.reason(
      JsDue.Facts(
        now = at,
        lastJsWindowAt = ledger.state(SqlLedger.LAST_JS_WINDOW_AT)?.toLongOrNull(),
        requested = ledger.state(SqlLedger.JS_REQUESTED) == "1" || ledger.countForJs(at) > 0,
        didWork = quiet || counts.moved,
        plannable = if (quiet) 0 else ledger.countPlannable(at),
        handedOver = handedOver,
      ),
    )
  }

  private fun requestJs() = ledger.setState(SqlLedger.JS_REQUESTED, "1")

  private fun attempt(what: String, body: () -> Unit) {
    try {
      body()
    } catch (e: Exception) {
      log(what, e)
    }
  }

  companion object {
    const val RAN = "ran"
    const val DEADLINE = "deadline"
    const val IDLE = "skipped-idle"
    const val AUTH = "skipped-auth"
    const val POLICY = "skipped-policy"

    private const val LEASE_MARGIN_MS = 10 * 60_000L

    /** UNAVAILABLE_AFTER_DIRECT_MS in backgroundTransport.ts. */
    private const val HAND_OVER_MS = 24 * 60 * 60_000L
  }
}
