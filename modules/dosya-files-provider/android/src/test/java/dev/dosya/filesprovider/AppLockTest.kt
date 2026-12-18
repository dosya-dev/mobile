package dev.dosya.filesprovider

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLockTest {
  private val t0 = 1_800_000_000_000L

  private fun record(
    enabled: Boolean = true, open: Boolean = true, after: Long = 60_000, away: Long? = null, stamp: Long = 5_000,
  ) = AppLockRecord(enabled, open, after, away, stamp)

  @Test fun `no lock configured is never locked`() {
    assertFalse(record(enabled = false, open = false).isLocked(t0, 6_000))
    assertFalse(record(enabled = false, away = t0 - 999_999).isLocked(t0, 999_999))
  }

  @Test fun `a closed gate is locked and an open one in front is not`() {
    assertTrue(record(open = false).isLocked(t0, 6_000))
    assertFalse(record().isLocked(t0, 6_000))
  }

  @Test fun `away locks once Lock after has passed`() {
    assertFalse(record(away = t0).isLocked(t0 + 59_999, 5_000L + 59_999))
    assertTrue(record(away = t0).isLocked(t0 + 60_000, 5_000L + 60_000))
    assertTrue(record(after = 0, away = t0).isLocked(t0, 5_000))
  }

  @Test fun `a clock set back never skips the lock`() {
    assertTrue(record(away = t0).isLocked(t0 - 1, 5_001))
    // Set back to inside the window after it ran out: the boot clock still knows.
    assertTrue(record(away = t0).isLocked(t0 + 10_000, 5_000L + 3_600_000))
  }

  @Test fun `a restart locks`() {
    assertTrue(record(stamp = 500_000).isLocked(t0, 1_000))
    assertTrue(record(away = t0, stamp = 500_000).isLocked(t0 + 1, 1_000))
  }

  @Test fun `nothing stored is open and garbage is closed`() {
    assertFalse(AppLockRecord.isLocked(null, t0, 0))
    assertTrue(AppLockRecord.isLocked("nope", t0, 0))
    assertTrue(AppLockRecord.isLocked("""{"enabled":true}""", t0, 0))
  }

  @Test fun `round trips`() {
    val front = record()
    assertEquals(front, AppLockRecord.fromJson(front.toJson()))
    val away = record(away = t0)
    assertEquals(away, AppLockRecord.fromJson(away.toJson()))
  }

  @Test fun `reads the JS report`() {
    val r = AppLockRecord.fromReport("""{"enabled":true,"open":true,"lockAfter":300,"awaySince":null}""", null, 7_000)!!
    assertEquals(AppLockRecord(true, true, 300_000, null, 7_000), r)
    val away = AppLockRecord.fromReport("""{"enabled":true,"open":true,"lockAfter":300,"awaySince":$t0}""", r, 9_000)!!
    assertEquals(AppLockRecord(true, true, 300_000, t0, 9_000), away)
    assertNull(AppLockRecord.fromReport("""{"enabled":true}""", null, 0))
    assertNull(AppLockRecord.fromReport("nope", null, 0))
  }

  @Test fun `writing the same away time again keeps its boot-clock stamp`() {
    val first = AppLockRecord.fromReport("""{"enabled":true,"open":true,"lockAfter":60,"awaySince":$t0}""", null, 9_000)!!
    val again = AppLockRecord.fromReport("""{"enabled":true,"open":true,"lockAfter":60,"awaySince":$t0}""", first, 50_000)!!
    assertEquals(9_000L, again.stampedUptimeMs)
    // A new away time, or a restart in between, stamps afresh.
    val later = AppLockRecord.fromReport("""{"enabled":true,"open":true,"lockAfter":60,"awaySince":${t0 + 5}}""", first, 50_000)!!
    assertEquals(50_000L, later.stampedUptimeMs)
    val rebooted = AppLockRecord.fromReport("""{"enabled":true,"open":true,"lockAfter":60,"awaySince":$t0}""", first, 100)!!
    assertEquals(100L, rebooted.stampedUptimeMs)
  }
}
