package dev.dosya.backupservice

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LedgerGateTest {
  private val gate = LedgerGate()
  private val noHost = { false }
  private fun openNow(stop: () -> Unit = {}) = gate.open(noHost, stop) { "db" }

  @Test fun `the app waits until the worker has closed the file`() = runBlocking {
    var stopped = false
    assertEquals("db", openNow { stopped = true })
    val taking = async { gate.take("m1") { false } }
    delay(50)
    assertTrue(stopped)
    assertFalse(taking.isCompleted)
    assertFalse(gate.free(noHost))
    gate.closed()
    withTimeout(1_000) { taking.await() }
    assertNull(openNow())
    gate.giveBack("m1")
    assertEquals("db", openNow())
  }

  @Test fun `answers at once when nothing is open`() = runBlocking {
    withTimeout(1_000) { gate.take("m1") { false } }
    assertNull(openNow())
  }

  @Test fun `stays shut while a host is up`() {
    assertNull(gate.open({ true }, {}) { throw AssertionError("opened") })
    openNow()
    assertTrue(gate.free(noHost))
    assertFalse(gate.free { true })
  }

  @Test fun `a reload hands it on, and an instance that is gone takes nothing`() = runBlocking {
    gate.take("m1") { false }
    gate.take("m2") { false }
    gate.giveBack("m1")
    assertNull(openNow())
    gate.giveBack("m2")
    gate.take("m1") { true }
    assertEquals("db", openNow())
  }

  @Test fun `a file that would not open is not counted as open`() = runBlocking {
    assertThrows(IllegalStateException::class.java) { gate.open<String>(noHost, {}) { throw IllegalStateException() } }
    withTimeout(1_000) { gate.take("m1") { false } }
  }
}
