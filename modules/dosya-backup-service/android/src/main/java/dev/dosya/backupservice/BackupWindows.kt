package dev.dosya.backupservice

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred

/**
 * The window [BackupWorker] gives JS, shared by the worker and the module (the
 * shape of PersonasWindows in modules/dosya-personas-background). At most one
 * is open at a time: JS ends it without naming it.
 *
 * The event is buffered until JS listens, because the worker opens the window
 * before the JS host has loaded. A window that ends while its event is still
 * buffered is dropped, so a later listener is never handed a dead one.
 */
object BackupWindows {
  const val WINDOW_EVENT = "onWorkerWindow"

  enum class End {
    /** JS: nothing left that this run could do. */
    OK,
    /** JS: work left for a later run. */
    RETRY,
    /** The JS host that had the window was destroyed. */
    HOST_GONE,
    /** Ended by the worker: the cap, no listener in time, or WorkManager stopped the run. */
    ENDED_HERE,
  }

  private class Window(val deadlineMs: Long, val body: Map<String, Any?>) {
    val ended = CompletableDeferred<End>()
    var seen = false
  }

  private val lock = Any()
  private var window: Window? = null
  private var listening = false
  private var owner: Any? = null
  private var emitter: ((String, Map<String, Any?>) -> Unit)? = null

  /**
   * Opens a window and sends (or buffers) its event. [deadlineMs] is epoch ms.
   * [nativePass] is what the run did before it (NativePassReport in index.ts),
   * null when nothing.
   */
  fun open(deadlineMs: Long, charging: Boolean, source: String, nativePass: Map<String, Any>? = null): Deferred<End> {
    val body = mapOf(
      "deadlineMs" to deadlineMs.toDouble(),
      "openedAt" to System.currentTimeMillis().toDouble(),
      "charging" to charging,
      "source" to source,
    )
    val next = Window(deadlineMs, if (nativePass == null) body else body + ("nativePass" to nativePass))
    synchronized(lock) {
      // The worker runs one at a time, so there is none to replace.
      window?.ended?.complete(End.ENDED_HERE)
      window = next
      deliver()
    }
    return next.ended
  }

  /** Whether JS was handed the open window. */
  fun seen(): Boolean = synchronized(lock) { window?.seen == true }

  /** Ends the open window. A no-op when there is none. */
  fun end(how: End) {
    synchronized(lock) {
      val open = window ?: return
      window = null
      open.ended.complete(how)
    }
  }

  /** Milliseconds left in the open window, 0 past its deadline, -1 without one. */
  fun remainingMs(): Double = synchronized(lock) {
    val open = window ?: return@synchronized -1.0
    (open.deadlineMs - System.currentTimeMillis()).coerceAtLeast(0L).toDouble()
  }

  /** [by] is the module instance: a reload can create the next one before the last is gone. */
  fun attach(by: Any, send: (String, Map<String, Any?>) -> Unit) {
    synchronized(lock) {
      owner = by
      emitter = send
      listening = false
    }
  }

  /**
   * The JS host went away. A window JS already had ends with it: nothing is
   * left to call workerWindowDone. One still buffered waits for the next host.
   */
  fun detach(by: Any) {
    synchronized(lock) {
      if (owner !== by) return
      owner = null
      emitter = null
      listening = false
      if (window?.seen == true) end(End.HOST_GONE)
    }
  }

  fun startListening(by: Any) {
    synchronized(lock) {
      if (owner !== by) return
      listening = true
      deliver()
    }
  }

  fun stopListening(by: Any) {
    synchronized(lock) { if (owner === by) listening = false }
  }

  /** Under [lock]. The emitter only queues the event for JS and never calls back in here. */
  private fun deliver() {
    val open = window ?: return
    val send = emitter ?: return
    if (!listening || open.seen) return
    open.seen = true
    send(WINDOW_EVENT, open.body)
  }
}
