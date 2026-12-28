package dev.dosya.backupservice

import kotlinx.coroutines.CompletableDeferred

/**
 * Who has the ledger file open. The app reads it with expo-sqlite's own copy
 * of SQLite and the worker with Android's. Two copies in one process must
 * never have the same file open: either one closing it drops the other's
 * locks, which can damage the file. So the worker opens it only while no JS
 * host exists, and JS waits in [take] until the worker has closed it.
 */
internal class LedgerGate {
  private class Open(val stop: () -> Unit) {
    val closed = CompletableDeferred<Unit>()
  }

  private val lock = Any()
  private var takenBy: Any? = null
  private var open: Open? = null

  /**
   * For the worker: runs [opening], unless JS has the file or [hostUp]. Null
   * then. [stop] asks the run to end; it must not block. A run that got the
   * file calls [closed] once it has closed it, whatever happened.
   */
  fun <T : Any> open(hostUp: () -> Boolean, stop: () -> Unit, opening: () -> T): T? = synchronized(lock) {
    if (takenBy != null || open != null || hostUp()) return@synchronized null
    opening().also { open = Open(stop) }
  }

  fun closed() {
    synchronized(lock) {
      open?.closed?.complete(Unit)
      open = null
    }
  }

  /** Whether the run may start another batch. */
  fun free(hostUp: () -> Boolean): Boolean = synchronized(lock) { takenBy == null && !hostUp() }

  /**
   * For JS: returns once the worker has closed the file, and keeps it from
   * opening it until [giveBack]. [by] is the module instance; one that is
   * already [gone] takes nothing, or nobody would give it back.
   */
  suspend fun take(by: Any, gone: () -> Boolean) {
    val running = synchronized(lock) {
      if (!gone()) takenBy = by
      open?.also { it.stop() }
    }
    running?.closed?.await()
  }

  /** Only by the instance that holds it: a reload creates the next one first. */
  fun giveBack(by: Any) {
    synchronized(lock) { if (takenBy === by) takenBy = null }
  }

  /** Ends a run without taking the file. */
  fun stopRun() {
    synchronized(lock) { open?.stop?.invoke() }
  }

  companion object {
    val shared = LedgerGate()
  }
}
