package dev.dosya.backupservice

import org.json.JSONArray
import org.json.JSONObject

/** The worker's own linked session. It never sees the app's. */
internal data class WorkerSession(val access: String, val refresh: String)

internal data class WorkerFilters(
  val mediaTypes: List<String>,
  /** MediaStore bucket ids. Null: every album. Empty: none. */
  val albumIds: List<String>?,
  /** Unix seconds. */
  val dateFloor: Long?,
  val maxBytes: Long?,
)

/** WorkerConfig in index.ts, as the worker reads it. */
internal data class WorkerConfig(
  val apiBaseUrl: String,
  val workspaceId: String,
  val workspaceName: String,
  val deviceFolderName: String,
  val ledgerPath: String,
  val filters: WorkerFilters,
  val session: WorkerSession?,
  val userId: String,
  val deviceId: String,
  val requiresUnmetered: Boolean,
  val requiresCharging: Boolean,
  val minBatteryPercent: Int,
) {
  companion object {
    private const val VERSION = 1

    /** Null for anything this worker does not understand: it then leaves its runs to JS. */
    fun parse(json: JSONObject): WorkerConfig? = try {
      if (json.getInt("v") != VERSION) {
        null
      } else {
        val filters = json.getJSONObject("filters")
        WorkerConfig(
          apiBaseUrl = json.text("apiBaseUrl").trimEnd('/'),
          workspaceId = json.text("workspaceId"),
          workspaceName = json.optString("workspaceName"),
          deviceFolderName = json.text("deviceFolderName"),
          ledgerPath = json.text("ledgerPath"),
          filters = WorkerFilters(
            mediaTypes = filters.getJSONArray("mediaTypes").strings(),
            albumIds = if (filters.isNull("albumIds")) null else filters.getJSONArray("albumIds").strings(),
            dateFloor = filters.numberOrNull("dateFloor"),
            maxBytes = filters.numberOrNull("maxBytes"),
          ),
          session = session(json),
          userId = json.text("userId"),
          deviceId = json.optString("deviceId"),
          requiresUnmetered = json.optBoolean("requiresUnmetered", true),
          requiresCharging = json.optBoolean("requiresCharging", false),
          minBatteryPercent = json.optInt("minBatteryPercent", 20),
        )
      }
    } catch (_: Exception) {
      null
    }

    fun session(json: JSONObject): WorkerSession? {
      val pair = json.optJSONObject("session") ?: return null
      return WorkerSession(pair.text("access"), pair.text("refresh"))
    }

    private fun JSONObject.text(key: String): String =
      if (isNull(key)) throw IllegalArgumentException(key)
      else getString(key).ifEmpty { throw IllegalArgumentException(key) }

    private fun JSONObject.numberOrNull(key: String): Long? = if (isNull(key)) null else getLong(key)

    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
  }
}

/** One value on disk. Every write is there before the call returns. */
internal interface BlobStore {
  /** Null when there is none, or none that can be read. */
  fun read(): String?
  fun write(value: String): Boolean
  fun clear(): Boolean
}

/** WorkerSessionState in index.ts. */
internal data class SessionState(val present: Boolean, val endedAt: Long?)

/**
 * The stored config and the session in it. JS replaces the config while a run
 * may be renewing the session, so every read-and-write is under one lock,
 * which is never held over a request.
 */
internal class ConfigVault(private val blobs: BlobStore) {
  private val lock = Any()

  /** From JS. Without a session it keeps the stored one, if that is the same user's. */
  fun set(json: String): Unit = synchronized(lock) {
    val next = JSONObject(json)
    val config = WorkerConfig.parse(next) ?: throw IllegalArgumentException("Not a worker config")
    next.remove(ENDED_AT)
    if (config.session == null) {
      next.put(SESSION, JSONObject.NULL)
      val stored = stored()
      if (stored != null && stored.optString("userId") == config.userId) {
        stored.optJSONObject(SESSION)?.let { next.put(SESSION, it) }
        if (!stored.isNull(ENDED_AT)) next.put(ENDED_AT, stored.getLong(ENDED_AT))
      }
    }
    if (!blobs.write(next.toString())) {
      // The one before it has the wrong settings by now.
      blobs.clear()
      throw IllegalStateException("The worker config could not be stored")
    }
  }

  fun clear(): Unit = synchronized(lock) {
    if (!blobs.clear()) throw IllegalStateException("The worker config could not be removed")
  }

  fun read(): WorkerConfig? = synchronized(lock) { stored()?.let { WorkerConfig.parse(it) } }

  fun sessionState(): SessionState = synchronized(lock) {
    val stored = stored() ?: return@synchronized SessionState(false, null)
    SessionState(
      present = WorkerConfig.parse(stored)?.session != null,
      endedAt = if (stored.isNull(ENDED_AT)) null else stored.optLong(ENDED_AT),
    )
  }

  /** Stores what the server gave for [sent]. False when the config is gone, has another pair by now, or cannot be written. */
  fun renew(sent: String, next: WorkerSession): Boolean = synchronized(lock) {
    val stored = holding(sent) ?: return@synchronized false
    stored.put(SESSION, JSONObject().put("access", next.access).put("refresh", next.refresh))
    blobs.write(stored.toString())
  }

  /** The server ended the session [sent] belongs to. The rest of the config stays. */
  fun end(sent: String, now: Long): Boolean = synchronized(lock) {
    val stored = holding(sent) ?: return@synchronized false
    stored.put(SESSION, JSONObject.NULL).put(ENDED_AT, now)
    blobs.write(stored.toString())
  }

  private fun holding(refresh: String): JSONObject? =
    stored()?.takeIf { it.optJSONObject(SESSION)?.optString("refresh") == refresh }

  private fun stored(): JSONObject? = try {
    blobs.read()?.let { JSONObject(it) }
  } catch (_: Exception) {
    null
  }

  private companion object {
    const val SESSION = "session"
    const val ENDED_AT = "endedAt"
  }
}
