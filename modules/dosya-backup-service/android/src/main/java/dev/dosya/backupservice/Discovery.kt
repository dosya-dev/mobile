package dev.dosya.backupservice

import java.io.InputStream

/** A photo or video as MediaStore lists it. */
internal data class MediaItem(
  /** MediaStore's _ID; expo-media-library's asset id, and so the ledger's. */
  val id: String,
  val name: String,
  /** 0 while the file is still being written. */
  val size: Long,
  /** DATE_TAKEN, epoch ms. */
  val takenMs: Long,
  val mime: String?,
  /** DATE_ADDED, epoch ms, in whole seconds. */
  val addedMs: Long = 0,
) {
  val createdAtS: Long get() = Math.floorDiv(takenMs, 1000L)
}

/** The bytes of one photo or video. */
internal interface MediaFile {
  val isVideo: Boolean
  /** -1 when it cannot be read. */
  fun size(): Long
  /** Fewer than [length] only at the end of the file. */
  fun read(position: Long, length: Int): ByteArray
  fun open(): InputStream
}

/** The date a look goes by. */
internal enum class Look(val column: String, val tickMs: Long) {
  TAKEN("datetaken", 1) {
    override fun of(item: MediaItem) = item.takenMs
  },
  ADDED("date_added", 1000) {
    override fun of(item: MediaItem) = item.addedMs
  };

  abstract fun of(item: MediaItem): Long
}

internal interface MediaSource {
  /** Items [selection] matches, oldest first by [look], at most [limit]. */
  fun list(selection: String, limit: Int, look: Look = Look.TAKEN): List<MediaItem>
  /** Null when the item is gone. */
  fun file(id: String): MediaFile?
}

/**
 * Finds what was added since the last look and puts it in the ledger. Looks
 * twice: by when a photo was taken, as the app does, and by when it came to
 * the phone, for one with an older date or none (a chat's picture, a card's,
 * another phone's). What both miss is found by the app's full look through
 * the library, which gets a window of its own once a day.
 */
internal class Discovery(
  private val ledger: SqlLedger,
  private val media: MediaSource,
  private val config: WorkerConfig,
  private val now: () -> Long,
) {
  /** Returns how many it added. */
  fun run(): Int {
    val at = now()
    val newest = { ledger.newestCreatedAtS(at / 1000)?.times(1000) }
    return look(Look.TAKEN, SqlLedger.watermarkKey(config.workspaceId), at) { newest() ?: (at - DAY_MS) } +
      look(Look.ADDED, SqlLedger.addedKey(config.workspaceId), at) { at - DAY_MS }
  }

  private fun look(look: Look, key: String, at: Long, first: () -> Long): Int {
    val stored = ledger.state(key)?.toLongOrNull()
    val start = stored ?: first()
    val selection = selection(look, start, config.filters) ?: return 0
    val items = media.list(selection, LIMIT, look)
    val added = ledger.discover(items.filter { it.size > 0 })
    // After the rows are written: a run that dies in between looks again.
    val next = watermark(look, start, items, at)
    if (next > start || stored == null) ledger.setState(key, next.toString())
    return added
  }

  /**
   * Gives rows the app's own runs left as failed their next try, for those
   * whose file is still there and still wanted. The app decides about the
   * others: the ledger alone knows neither albums nor what was deleted.
   */
  fun reopenFailed() {
    val failed = ledger.failed()
    // The video of a Motion Photo goes by its photo.
    val ids = failed.associateWith { it.removeSuffix(PAIR_SUFFIX) }
    val selection = selection(ids.values.toSet(), config.filters) ?: return
    val there = media.list(selection, failed.size).mapTo(HashSet()) { it.id }
    ledger.reopen(failed.filter { ids[it] in there })
  }

  companion object {
    const val LIMIT = 500
    private const val DAY_MS = 24 * 60 * 60_000L

    /** livePhotoLedgerId in src/backup/livePhoto.ts. */
    private const val PAIR_SUFFIX = "#video"

    /**
     * The query expo-media-library makes for the same filters, or null when
     * they leave nothing. 1 and 3 are MediaStore's image and video types.
     */
    fun selection(look: Look, afterMs: Long, filters: WorkerFilters): String? {
      val wanted = wanted(filters) ?: return null
      val floorMs = filters.dateFloor?.times(1000)
      if (look == Look.ADDED) return "$wanted AND date_added > ${afterMs / 1000}${floor(floorMs)}"
      return "$wanted AND datetaken > ${maxOf(afterMs, floorMs ?: 0L)}"
    }

    /** Those of [ids] the filters let through. */
    fun selection(ids: Set<String>, filters: WorkerFilters): String? {
      val rows = ids.mapNotNull { it.toLongOrNull() }
      val wanted = wanted(filters)
      if (rows.isEmpty() || wanted == null) return null
      return "$wanted AND _id IN (${rows.joinToString(",")})${floor(filters.dateFloor?.times(1000))}"
    }

    private fun wanted(filters: WorkerFilters): String? {
      val types = filters.mediaTypes.mapNotNull { mapOf("photo" to 1, "video" to 3)[it] }.distinct()
      // Bucket ids are numbers, and go into the text as such.
      val albums = filters.albumIds?.mapNotNull { it.toLongOrNull() }
      if (types.isEmpty() || albums?.isEmpty() == true) return null
      val inAlbums = if (albums == null) "" else "bucket_id IN (${albums.joinToString(",")}) AND "
      return "${inAlbums}media_type IN (${types.joinToString(",")})"
    }

    private fun floor(ms: Long?): String = if (ms == null) "" else " AND datetaken > $ms"

    /** Where the next look begins, after [items] (oldest first) were found from [start]. */
    fun watermark(look: Look, start: Long, items: List<MediaItem>, now: Long): Long {
      val last = items.lastOrNull()?.let { look.of(it) } ?: return start
      // Never past now: one photo dated years ahead would end the search for good.
      var next = minOf(last, now)
      // A full page may have cut off others of the same moment.
      val before = minOf(last - look.tickMs, now)
      if (items.size >= LIMIT && before > start) next = before
      // One still being written is looked at again, for a day.
      val unfinished = items.firstOrNull { it.size <= 0 && now - look.of(it) <= DAY_MS }
      if (unfinished != null) next = minOf(next, look.of(unfinished) - look.tickMs)
      return maxOf(next, start)
    }
  }
}
