package dev.dosya.backupservice

import android.database.Cursor
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.util.Log
import java.io.File

/** The ledger file through Android's own SQLite. Only behind [LedgerGate]. */
internal class AndroidSqlDb private constructor(private val db: SQLiteDatabase) : SqlDb {

  override fun query(sql: String, vararg args: Any): List<List<Any?>> =
    db.rawQuery(sql, Array(args.size) { args[it].toString() }).use { cursor ->
      val rows = ArrayList<List<Any?>>(cursor.count)
      while (cursor.moveToNext()) rows.add(List(cursor.columnCount) { value(cursor, it) })
      rows
    }

  override fun change(sql: String, vararg args: Any?): Int = db.compileStatement(sql).use { statement ->
    args.forEachIndexed { i, arg ->
      when (arg) {
        null -> statement.bindNull(i + 1)
        is Long -> statement.bindLong(i + 1, arg)
        is String -> statement.bindString(i + 1, arg)
        else -> throw IllegalArgumentException("Cannot bind ${arg.javaClass.name}")
      }
    }
    statement.executeUpdateDelete()
  }

  override fun <T> transaction(body: () -> T): T {
    db.beginTransaction()
    try {
      return body().also { db.setTransactionSuccessful() }
    } finally {
      db.endTransaction()
    }
  }

  override fun close() = db.close()

  private fun value(cursor: Cursor, column: Int): Any? = when (cursor.getType(column)) {
    Cursor.FIELD_TYPE_NULL -> null
    Cursor.FIELD_TYPE_INTEGER -> cursor.getLong(column)
    Cursor.FIELD_TYPE_FLOAT -> cursor.getDouble(column).toLong()
    else -> cursor.getString(column)
  }

  companion object {
    private const val TAG = "DosyaBackupWork"

    /** Null when the app has not made the file yet; it is never created here. */
    fun open(path: String): AndroidSqlDb? {
      if (!File(path).isFile) return null
      // Android's own handler deletes a file it takes for corrupt. This one
      // leaves it to the app.
      val keep = DatabaseErrorHandler { Log.e(TAG, "ledger reported as corrupt") }
      // Without the last flag Android makes a table of its own in the app's file.
      val flags = SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.NO_LOCALIZED_COLLATORS
      val db = SQLiteDatabase.openDatabase(path, null, flags, keep)
      try {
        // It answers with a row, so it is a query.
        db.rawQuery("PRAGMA busy_timeout = 5000", null).use { it.moveToFirst() }
      } catch (t: Throwable) {
        db.close()
        throw t
      }
      return AndroidSqlDb(db)
    }
  }
}
