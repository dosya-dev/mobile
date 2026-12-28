package dev.dosya.backupservice

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream

/** A file of the app's own source, which these tests hold the worker to. Gradle runs them in the module's android folder. */
fun appSource(path: String): String = File("../../../$path").readText()

/** The bytes fingerprintVectors.json describes. */
fun patternBytes(size: Int): ByteArray = ByteArray(size) { i -> (i * 31 + (i shr 8) * 7 + 11).toByte() }

internal class MemoryBlobs(var value: String? = null) : BlobStore {
  var writable = true
  override fun read() = value
  override fun write(value: String): Boolean {
    if (writable) this.value = value
    return writable
  }
  override fun clear(): Boolean {
    value = null
    return true
  }
}

fun configJson(
  base: String = "https://api.example",
  session: JSONObject? = JSONObject().put("access", "a0").put("refresh", "r0"),
  userId: String = "u1",
  maxBytes: Long? = null,
): JSONObject = JSONObject(
  """{"v":1,"workspaceId":"w1","workspaceName":"Personal","deviceFolderName":"Pixel 9","ledgerPath":"/x/backup.db",
     "filters":{"mediaTypes":["photo","video"],"albumIds":null,"dateFloor":null,"maxBytes":null},
     "deviceId":"d1","requiresUnmetered":true,"requiresCharging":false,"minBatteryPercent":20}""",
).put("apiBaseUrl", base).put("userId", userId).put("session", session ?: JSONObject.NULL)
  .also { it.getJSONObject("filters").put("maxBytes", maxBytes ?: JSONObject.NULL) }

internal class BytesFile(private val bytes: ByteArray, override val isVideo: Boolean = false) : MediaFile {
  /** What the next calls to [size] say, before the truth. */
  val sizes = ArrayDeque<Long>()
  override fun size(): Long = sizes.removeFirstOrNull() ?: bytes.size.toLong()
  override fun read(position: Long, length: Int): ByteArray =
    bytes.copyOfRange(position.toInt(), minOf(bytes.size, position.toInt() + length))
  override fun open(): InputStream = ByteArrayInputStream(bytes)
}

internal class MemoryMedia : MediaSource {
  val files = HashMap<String, MediaFile>()
  var items = emptyList<MediaItem>()
  val selections = ArrayList<String>()
  /** What a look by ids lets through. */
  var wanted: (id: String) -> Boolean = { it in files }
  override fun list(selection: String, limit: Int, look: Look): List<MediaItem> {
    val ids = Regex("_id IN \\(([\\d,]+)\\)").find(selection)?.groupValues?.get(1)?.split(",")
    if (ids != null) return ids.filter(wanted).map { MediaItem(it, "$it.jpg", 5, 0, null) }.take(limit)
    selections.add(selection)
    return items.sortedBy { look.of(it) }.take(limit)
  }
  override fun file(id: String): MediaFile? = files[id]
}

/**
 * The ledger's tables in memory. It answers each statement as SQLite does; that
 * the statements do this on the real tables is workerContract.test.ts's to show.
 */
internal class MemoryDb : SqlDb {
  class Row(val id: String, var name: String = "$id.jpg", var size: Long = 0, var createdAt: Long = 0) {
    var status = "pending"
    var attempts = 0L
    var fingerprint: String? = null
    var remoteFileId: String? = null
    var error: String? = null
    var code: String? = null
    var reason: String? = null
    var until: Long? = null
    var waits = 0L
    var firstWait: Long? = null
    var pairChecked = false
    var session: String? = null
    var owner: String? = null
    var leaseUntil: Long? = null
    val plain get() = !id.endsWith("#video")
  }

  val rows = LinkedHashMap<String, Row>()
  val state = HashMap<String, String>()
  val folders = HashMap<String, String>()
  val runs = ArrayList<List<Any?>>()
  var failOn: String? = null
  var lastLease: Long? = null
  var closed = false

  fun row(id: String, change: Row.() -> Unit = {}): Row = Row(id).apply(change).also { rows[id] = it }

  private fun plannable(now: Long) = rows.values.filter { it.status == "pending" && it.attempts < 5 && (it.until ?: 0) <= now }
  private fun fits(r: Row) = r.plain && r.size <= Uploader.MAX_SINGLE_SHOT

  override fun query(sql: String, vararg args: Any): List<List<Any?>> {
    check(!closed)
    if (sql == failOn) throw IllegalStateException("database disk image is malformed")
    return when (sql) {
      WorkerSql.STATE_GET -> listOfNotNull(state[args[0]]).map { listOf(it) }
      WorkerSql.NEWEST_CREATED_AT -> listOf(listOf(rows.values.map { it.createdAt }.filter { it <= args[1] as Long }.maxOrNull()))
      WorkerSql.FAILED -> rows.values.filter { it.status == "error" && it.attempts < 5 && it.waits <= 50 }
        .sortedWith(compareBy({ it.attempts }, { it.createdAt }, { it.id })).take(200).map { listOf(it.id) }
      WorkerSql.PICK -> plannable(args[1] as Long)
        .filter { fits(it) && !(it.owner != null && it.owner != "worker" && it.leaseUntil!! > args[2] as Long) }
        .sortedWith(compareBy({ it.attempts }, { it.createdAt }, { it.id })).take(200)
        .map { listOf(it.id, it.name, it.size, it.createdAt, it.attempts, null, it.fingerprint, it.session) }
      WorkerSql.COUNT_FOR_JS -> listOf(listOf(plannable(args[1] as Long).count { !fits(it) }.toLong()))
      WorkerSql.COUNT_PLANNABLE -> listOf(listOf(plannable(args[1] as Long).size.toLong()))
      WorkerSql.FOLDER_GET -> listOfNotNull(folders[args[1]]).map { listOf(it) }
      else -> throw IllegalArgumentException(sql)
    }
  }

  override fun change(sql: String, vararg args: Any?): Int {
    check(!closed)
    args.forEach { require(it == null || it is Long || it is String) { "cannot bind $it" } }
    fun held(id: Any?, body: Row.() -> Unit): Int {
      val r = rows[id]?.takeIf { it.status == "pending" && it.owner == "worker" } ?: return 0
      r.body()
      return 1
    }
    fun Row.end() {
      owner = null
      leaseUntil = null
    }
    return when (sql) {
      WorkerSql.STATE_SET -> 1.also { state[args[0] as String] = args[1] as String }
      WorkerSql.DISCOVER -> {
        if (args[1] in rows) return 0
        row(args[1] as String) { name = args[2] as String; size = args[3] as Long; createdAt = args[4] as Long }
        1
      }
      WorkerSql.REOPEN -> {
        val r = rows[args[1]]?.takeIf { it.status == "error" && it.attempts < 5 } ?: return 0
        r.status = "pending"
        r.until = null
        1
      }
      WorkerSql.LEASE -> {
        val r = rows[args[2]] ?: return 0
        if (r.owner != null && r.owner != "worker" && r.leaseUntil!! > args[3] as Long) return 0
        r.owner = "worker"
        r.leaseUntil = args[0] as Long
        lastLease = r.leaseUntil
        1
      }
      WorkerSql.RELEASE -> held(args[1]) { end() }
      WorkerSql.RELEASE_ALL -> rows.values.filter { it.owner == "worker" }.onEach { it.end() }.size
      WorkerSql.SET_SIZE -> held(args[2]) { size = args[0] as Long }
      WorkerSql.PAIR_CHECKED -> held(args[1]) { pairChecked = true }
      WorkerSql.SET_SESSION -> held(args[5]) { session = args[0] as String; fingerprint = args[1] as String }
      WorkerSql.CLEAR_SESSION -> held(args[1]) { session = null }
      WorkerSql.UPLOADED -> held(args[5]) {
        status = "uploaded"; remoteFileId = args[0] as String; fingerprint = args[1] as String; size = args[2] as Long
        session = null; end()
      }
      WorkerSql.SKIPPED_LARGE -> held(args[3]) { status = "skipped_large"; error = args[1] as String; end() }
      WorkerSql.WAIT -> held(args[7]) {
        reason = args[0] as String; until = args[1] as Long?; code = args[2] as String; error = args[3] as String
        waits++; firstWait = firstWait ?: args[4] as Long; session = args[5] as String?; end()
      }
      WorkerSql.WAIT_LIMIT -> {
        val r = rows[args[2]]?.takeIf { it.status == "pending" && it.waits > 50 && it.firstWait!! <= args[3] as Long } ?: return 0
        r.status = "error"
        r.error = args[0] as String
        r.reason = null
        r.until = null
        1
      }
      WorkerSql.CHARGE -> held(args[3]) {
        attempts++; if (attempts >= 5) status = "error"
        error = args[0] as String; code = args[1] as String; session = null; end()
      }
      WorkerSql.FOLDER_PUT -> 1.also { folders[args[1] as String] = args[2] as String }
      WorkerSql.FOLDER_DELETE -> if (folders.remove(args[1]) != null) 1 else 0
      WorkerSql.RECORD_RUN -> 1.also { runs.add(args.toList()) }
      else -> throw IllegalArgumentException(sql)
    }
  }

  override fun <T> transaction(body: () -> T): T = body()
  override fun close() { closed = true }
}
