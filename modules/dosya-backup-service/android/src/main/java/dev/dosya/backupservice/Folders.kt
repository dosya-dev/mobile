package dev.dosya.backupservice

import org.json.JSONObject
import java.util.TimeZone

/** The folder a photo goes into. Known ones come from the cache the app writes too. */
internal class Folders(
  private val ledger: SqlLedger,
  private val api: WorkerApi,
  private val config: WorkerConfig,
  private val now: () -> Long,
  private val zone: TimeZone = TimeZone.getDefault(),
) {
  suspend fun idFor(createdAtS: Long): String {
    val path = pathFor(createdAtS)
    ledger.folder(path, now())?.let { return it }
    // The server splits the path, uses the folders that are there and makes
    // the others, in one call.
    val body = JSONObject()
      .put("workspace_id", config.workspaceId)
      .put("parent_id", JSONObject.NULL)
      .put("name", path)
    val answer = try {
      api.post(PATH, body)
    } catch (e: ApiException) {
      // Somebody made one of them at the same moment: it is there now.
      if (e.status != 409) throw e
      api.post(PATH, body)
    }
    val id = answer.optJSONObject("folder")?.textOrNull("id") ?: throw NoAnswerException()
    ledger.putFolder(path, id, now())
    return id
  }

  /** The server no longer knows the folder: the next [idFor] asks it. */
  fun forget(createdAtS: Long) = ledger.forgetFolder(pathFor(createdAtS))

  private fun pathFor(createdAtS: Long) = BackupPath.folder(config.deviceFolderName, createdAtS, zone)

  private companion object {
    const val PATH = "/api/folders"
  }
}
