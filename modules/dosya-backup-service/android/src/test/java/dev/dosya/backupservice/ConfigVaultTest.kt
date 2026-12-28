package dev.dosya.backupservice

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ConfigVaultTest {
  private val blobs = MemoryBlobs()
  private val vault = ConfigVault(blobs)
  private val pair = WorkerSession("a0", "r0")

  @Test fun `reads what the app writes`() {
    val c = WorkerConfig.parse(configJson(base = "https://api.example/", maxBytes = 9))!!
    assertEquals("https://api.example", c.apiBaseUrl)
    assertEquals(WorkerFilters(listOf("photo", "video"), null, null, 9), c.filters)
    assertEquals(pair, c.session)
    assertEquals(20, c.minBatteryPercent)
    val albums = configJson().also { it.getJSONObject("filters").put("albumIds", org.json.JSONArray()).put("dateFloor", 5) }
    assertEquals(emptyList<String>(), WorkerConfig.parse(albums)!!.filters.albumIds)
    assertEquals(5L, WorkerConfig.parse(albums)!!.filters.dateFloor)
  }

  @Test fun `anything else is no config`() {
    assertNull(WorkerConfig.parse(configJson().put("v", 2)))
    for (key in listOf("apiBaseUrl", "workspaceId", "deviceFolderName", "ledgerPath", "userId", "filters")) {
      assertNull(key, WorkerConfig.parse(configJson().also { it.remove(key) }))
    }
    assertNull(WorkerConfig.parse(configJson(session = JSONObject().put("access", "a"))))
    assertThrows(Exception::class.java) { vault.set("{") }
    assertThrows(Exception::class.java) { vault.set("""{"v":1}""") }
    blobs.value = "not json"
    assertNull(vault.read())
    assertEquals(SessionState(false, null), vault.sessionState())
  }

  @Test fun `new settings keep the session, another user's do not`() {
    vault.set(configJson().toString())
    assertTrue(vault.renew("r0", WorkerSession("a1", "r1")))
    vault.set(configJson(session = null, maxBytes = 7).toString())
    assertEquals(WorkerSession("a1", "r1"), vault.read()!!.session)
    assertEquals(7L, vault.read()!!.filters.maxBytes)
    vault.set(configJson(session = null, userId = "u2").toString())
    assertNull(vault.read()!!.session)
    assertEquals(SessionState(false, null), vault.sessionState())
  }

  @Test fun `an ended session is remembered until there is a new one`() {
    vault.set(configJson().toString())
    assertEquals(SessionState(true, null), vault.sessionState())
    assertTrue(vault.end("r0", 77))
    assertEquals(SessionState(false, 77), vault.sessionState())
    assertEquals("w1", vault.read()!!.workspaceId)
    vault.set(configJson(session = null).toString())
    assertEquals(SessionState(false, 77), vault.sessionState())
    vault.set(configJson().toString())
    assertEquals(SessionState(true, null), vault.sessionState())
  }

  @Test fun `a late answer changes nothing after a sign-out or a new pair`() {
    vault.set(configJson().toString())
    assertFalse(vault.renew("older", WorkerSession("a1", "r1")))
    assertFalse(vault.end("older", 1))
    assertEquals(pair, vault.read()!!.session)
    vault.clear()
    assertFalse(vault.renew("r0", WorkerSession("a1", "r1")))
    assertNull(blobs.value)
  }

  @Test fun `a config that cannot be stored leaves none behind`() {
    vault.set(configJson().toString())
    blobs.writable = false
    assertFalse(vault.renew("r0", WorkerSession("a1", "r1")))
    assertThrows(IllegalStateException::class.java) { vault.set(configJson().toString()) }
    assertNull(vault.read())
  }
}
