package dev.dosya.backupservice

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64
import java.util.Locale
import java.util.TimeZone

class WorkerSqlTest {
  @Test fun `the statements are the ones the app's test runs`() {
    val json = JSONObject(appSource("src/backup/testing/workerStatements.json"))
    assertEquals(json.keys().asSequence().associateWith { json.getString(it) }, WorkerSql.all)
  }
}

class FingerprintTest {
  @Test fun `is the app's own for every vector`() {
    val vectors = JSONObject(appSource("src/backup/testing/fingerprintVectors.json")).getJSONArray("vectors")
    assertTrue(vectors.length() >= 6)
    for (i in 0 until vectors.length()) {
      val v = vectors.getJSONObject(i)
      val file = BytesFile(patternBytes(v.getInt("size")))
      assertEquals("size ${v.getInt("size")}", v.getString("sha256"), Fingerprint.of(file.size(), file::read))
    }
  }
}

class BackupPathTest {
  private val istanbul = TimeZone.getTimeZone("Europe/Istanbul")

  @Test fun `the month is the phone's own`() {
    val newYear = 1767214800L // 2025-12-31T21:00:00Z, midnight in Istanbul
    assertEquals("Mobile Backup/Pixel 9/Camera Roll/2026/01", BackupPath.folder("Pixel 9", newYear, istanbul))
    assertEquals("Mobile Backup/Pixel 9/Camera Roll/2025/12", BackupPath.folder("Pixel 9", newYear, TimeZone.getTimeZone("UTC")))
    assertEquals("Mobile Backup/P/Camera Roll/1970/01", BackupPath.folder("P", 0, istanbul))
  }

  @Test fun `the phone's language changes neither calendar nor digits`() {
    val before = Locale.getDefault()
    try {
      for (tag in listOf("th-TH-u-ca-buddhist", "ar-EG", "fa-IR")) {
        Locale.setDefault(Locale.forLanguageTag(tag))
        assertEquals("Mobile Backup/P/Camera Roll/2026/01", BackupPath.folder("P", 1767214800L, istanbul))
      }
    } finally {
      Locale.setDefault(before)
    }
  }

  @Test fun `types come from the name, as in the app`() {
    val app = Regex(""""?(\w+)"?: "((?:image|video)/[\w.-]+)"""").findAll(appSource("src/backup/mime.ts")).toList()
    assertTrue(app.size >= 19)
    for (m in app) assertEquals(m.groupValues[2], BackupPath.mime("a.b/IMG.${m.groupValues[1].uppercase()}", false))
    assertEquals("image/jpeg", BackupPath.mime(".jpg2", false))
    assertEquals("video/mp4", BackupPath.mime("clip", true))
  }
}

class JsDueTest {
  private val now = 1_900_000_000_000L
  private val calm = JsDue.Facts(now, now - 1, requested = false, didWork = true, plannable = 9)

  @Test fun `only for a reason`() {
    assertNull(JsDue.reason(calm))
    assertNull(JsDue.reason(calm.copy(didWork = false, plannable = 0)))
    assertNull(JsDue.reason(calm.copy(lastJsWindowAt = now - JsDue.MAX_AGE_MS)))
    assertEquals("requested", JsDue.reason(calm.copy(requested = true)))
    assertEquals("nothing-moved", JsDue.reason(calm.copy(didWork = false)))
    assertEquals("handed-over", JsDue.reason(calm.copy(handedOver = true)))
    assertNull(JsDue.reason(calm.copy(handedOver = true, plannable = 0)))
  }

  @Test fun `once a day, also after the clock was set back`() {
    for (last in listOf(null, now - JsDue.MAX_AGE_MS - 1, now + 1)) {
      assertEquals("daily", JsDue.reason(calm.copy(lastJsWindowAt = last)))
    }
    val app = appSource("src/backup/ledger.ts")
    assertTrue(app.contains("JS_WINDOW_MAX_AGE_MS = 24 * 60 * 60 * 1000"))
  }
}

class DiscoveryTest {
  private val now = 1_900_000_000_000L
  private val hour = 3_600_000L
  private val all = WorkerFilters(listOf("photo", "video"), null, null, null)
  private fun item(id: Int, taken: Long, size: Long = 5, added: Long = 0) = MediaItem("$id", "$id.jpg", size, taken, "image/jpeg", added)
  private fun selection(after: Long, filters: WorkerFilters) = Discovery.selection(Look.TAKEN, after, filters)
  private fun watermark(start: Long, items: List<MediaItem>, now: Long) = Discovery.watermark(Look.TAKEN, start, items, now)

  @Test fun `asks for what the filters let through`() {
    assertEquals("media_type IN (1,3) AND datetaken > 7", selection(7, all))
    assertEquals("bucket_id IN (-5,6) AND media_type IN (3) AND datetaken > 7", selection(7, all.copy(mediaTypes = listOf("video"), albumIds = listOf("-5", "6"))))
    assertNull(selection(7, all.copy(albumIds = emptyList())))
    assertNull(selection(7, all.copy(albumIds = listOf("1) OR (1=1"))))
    assertNull(selection(7, all.copy(mediaTypes = emptyList())))
    // By when it came to the phone. The user's floor is about when it was taken.
    assertEquals("media_type IN (1,3) AND date_added > 7", Discovery.selection(Look.ADDED, 7_999, all))
    assertEquals("media_type IN (1,3) AND date_added > 7 AND datetaken > 5000", Discovery.selection(Look.ADDED, 7_000, all.copy(dateFloor = 5)))
    assertEquals("media_type IN (1,3) AND _id IN (4,5) AND datetaken > 5000", Discovery.selection(linkedSetOf("4", "x", "5"), all.copy(dateFloor = 5)))
    assertNull(Discovery.selection(setOf("x"), all))
    assertNull(Discovery.selection(setOf("4"), all.copy(albumIds = emptyList())))
  }

  @Test fun `the next look begins at the newest one seen, and never goes back`() {
    val start = now - 10 * hour
    assertEquals(start, watermark(start, emptyList(), now))
    assertEquals(now - hour, watermark(start, listOf(item(1, now - 2 * hour), item(2, now - hour)), now))
    assertEquals(now, watermark(start, listOf(item(1, now + 1000 * hour)), now))
    // Still being written: seen again next time, but not for ever.
    assertEquals(now - 3 * hour - 1, watermark(start, listOf(item(1, now - 3 * hour, 0), item(2, now - hour)), now))
    assertEquals(now - hour, watermark(now - 50 * hour, listOf(item(1, now - 30 * hour, 0), item(2, now - hour)), now))
  }

  @Test fun `a full page leaves room for others of the same millisecond`() {
    val page = (1..Discovery.LIMIT).map { item(it, now - hour + it) }
    assertEquals(page.last().takenMs - 1, watermark(0, page, now))
    // All of one moment: past it, or it would never end.
    val same = (1..Discovery.LIMIT).map { item(it, now - hour) }
    assertEquals(now - hour, watermark(now - hour - 1, same, now))
    // date_added counts whole seconds.
    val added = (1..Discovery.LIMIT).map { item(it, 0, added = now - hour + it / 100 * 1000L) }
    assertEquals(now - hour + 4000, Discovery.watermark(Look.ADDED, 0, added, now))
  }

  @Test fun `one with an older date, or none, is found by when it came`() {
    val db = MemoryDb()
    db.row("old") { createdAt = (now - 5 * hour) / 1000; status = "uploaded" }
    db.state["android_native_added_ms_w1"] = "${now - 4 * hour}"
    val sent = item(1, 1_500_000_000_000, added = now - 2 * hour)
    val undated = item(2, 0, added = now - hour)
    val media = MemoryMedia().apply { items = listOf(undated, sent) }
    val discovery = Discovery(SqlLedger(db, "w1"), media, WorkerConfig.parse(configJson())!!) { now }
    assertEquals(2, discovery.run())
    assertEquals(listOf(1_500_000_000L, 0L), listOf("1", "2").map { db.rows[it]!!.createdAt })
    assertEquals("${now - hour}", db.state["android_native_added_ms_w1"])
    // The dates of these say nothing about how far the other look got.
    assertEquals("${now - 5 * hour}", db.state["android_native_watermark_ms_w1"])
    assertTrue(media.selections.last().endsWith("date_added > ${(now - 4 * hour) / 1000}"))
  }

  @Test fun `a failed row gets its next try when its file is there and wanted`() {
    val db = MemoryDb()
    for ((id, tries) in listOf("1" to 1L, "2" to 5L, "3" to 1L, "4" to 0L, "5#video" to 2L)) db.row(id) { status = "error"; attempts = tries }
    db.rows["4"]!!.waits = 51
    val media = MemoryMedia().apply { wanted = { it == "1" || it == "5" } }
    Discovery(SqlLedger(db, "w1"), media, WorkerConfig.parse(configJson())!!) { now }.reopenFailed()
    assertEquals(listOf("1", "5#video"), db.rows.values.filter { it.status == "pending" }.map { it.id })
    assertEquals(listOf(1L, 2L), listOf(db.rows["1"]!!.attempts, db.rows["5#video"]!!.attempts))
  }

  @Test fun `writes the rows, then how far it got`() {
    val db = MemoryDb()
    db.row("old") { createdAt = (now - 5 * hour) / 1000; status = "uploaded" }
    val media = MemoryMedia().apply { items = listOf(item(1, now - 2 * hour + 999), item(2, now - hour, 0)) }
    val config = WorkerConfig.parse(configJson())!!
    val discovery = Discovery(SqlLedger(db, "w1"), media, config) { now }
    assertEquals(1, discovery.run())
    assertTrue(media.selections[0].endsWith("datetaken > ${now - 5 * hour}"))
    assertEquals((now - 2 * hour) / 1000, db.rows["1"]!!.createdAt)
    assertNull(db.rows["2"])
    assertEquals("${now - hour - 1}", db.state["android_native_watermark_ms_w1"])
    assertEquals(0, discovery.run())
    assertTrue(media.selections[2].endsWith("datetaken > ${now - hour - 1}"))
  }

  @Test fun `with an empty ledger it begins a day back, and at the date floor if that is later`() {
    val media = MemoryMedia()
    val config = WorkerConfig.parse(configJson())!!
    Discovery(SqlLedger(MemoryDb(), "w1"), media, config) { now }.run()
    val floor = now / 1000 - 60
    Discovery(SqlLedger(MemoryDb(), "w1"), media, config.copy(filters = config.filters.copy(dateFloor = floor))) { now }.run()
    assertEquals(listOf("${now - 24 * hour}", "${floor * 1000}"), media.selections.filter { "date_added" !in it }.map { it.substringAfter("> ") })
  }
}

class MotionPhotoTest {
  @Test fun `is told as in the app`() {
    val vectors = JSONObject(appSource("src/backup/testing/motionPhotoVectors.json")).getJSONArray("vectors")
    assertTrue(vectors.length() >= 12)
    for (i in 0 until vectors.length()) {
      val v = vectors.getJSONObject(i)
      val want = if (v.isNull("offset")) null else v.getLong("offset")
      assertEquals(v.getString("name"), want, MotionPhoto.offset(Base64.getDecoder().decode(v.getString("header"))))
    }
  }
}

class RunPlanTest {
  private val minute = 60_000L

  @Test fun `plugged in it has the window, on battery the few minutes JS had`() {
    val cable = RunPlan(0, pluggedIn = true)
    assertEquals(listOf(7 * minute + 30_000, 4 * minute + 15_000), listOf(cable.nativeDeadline, cable.earlyDeadline))
    val battery = RunPlan(0, pluggedIn = false)
    assertEquals(listOf(4 * minute, 2 * minute), listOf(battery.nativeDeadline, battery.earlyDeadline))
    // What JS is told is WorkManager's limit in both cases.
    assertEquals(cable.windowEnd, battery.windowEnd)
  }

  @Test fun `JS is loaded only with time left for it`() {
    val cable = RunPlan(0, pluggedIn = true)
    assertTrue(cable.leavesTimeForJs(7 * minute))
    assertFalse(cable.leavesTimeForJs(7 * minute + 1))
    val battery = RunPlan(0, pluggedIn = false)
    assertTrue(battery.leavesTimeForJs(battery.earlyDeadline))
    assertFalse(battery.leavesTimeForJs(battery.nativeDeadline))
    assertFalse(battery.leavesTimeForJs(3 * minute))
  }
}

class RunRulesTest {
  private val config = WorkerConfig.parse(configJson())!!
  private val good = PhoneState(connected = true, onWifi = true, metered = false, pluggedIn = false, batteryPercent = 80, hot = false)
  private fun may(phone: PhoneState, c: WorkerConfig = config) = RunRules.mayStart(c, phone) to RunRules.mayGoOn(c, phone)
  private val yes = true to true
  private val no = false to false

  @Test fun `Wi-Fi only means Wi-Fi, also where a mobile plan has no limit`() {
    assertEquals(yes, may(good))
    assertEquals(no, may(good.copy(onWifi = false)))
    assertEquals(no, may(good.copy(metered = true)))
    val any = config.copy(requiresUnmetered = false)
    assertEquals(yes, may(good.copy(onWifi = false, metered = true), any))
    assertEquals(no, may(good.copy(connected = false), any))
  }

  @Test fun `the charger, and the battery at the start only`() {
    val charging = config.copy(requiresCharging = true)
    assertEquals(no, may(good, charging))
    assertEquals(yes, may(good.copy(pluggedIn = true, batteryPercent = 3), charging))
    assertEquals(yes, may(good.copy(batteryPercent = 20)))
    assertEquals(false to true, may(good.copy(batteryPercent = 19)))
  }

  @Test fun `a hot phone rests`() = assertEquals(no, may(good.copy(pluggedIn = true, hot = true)))
}
