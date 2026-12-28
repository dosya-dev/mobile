import { openBackupDatabase } from "./ledger";

export interface BackupRunRecord {
  id: string;
  workspace_name: string | null;
  uploaded: number;
  deduped: number;
  skipped_large: number;
  failed: number;
  at: number;
  /** How the run was woken and what it managed. Optional: rows written by
   * earlier builds, and runs that do not know, carry null. Counts only. */
  platform?: string | null;
  /** relaunch / processing / charge / refresh / worker / launch / foreground,
   * overnight for a session on the overnight screen, or worker-native
   * (NATIVE_WORKER_WINDOW_KIND). */
  window_kind?: string | null;
  /** How long the window was, in ms. */
  window_ms?: number | null;
  /** Finished jobs recorded, rows planned, jobs handed to the system. */
  settled?: number | null;
  planned?: number | null;
  queued?: number | null;
  /** Time spent exporting from the library, in ms. */
  staging_ms?: number | null;
  /** How the window ended, one short word. */
  outcome?: string | null;
}

/** A run of Android's worker without JS. The row is written by native code,
 * into this table and these columns; it creates neither, so the table has to
 * be there before the worker's first run (openHistory). */
export const NATIVE_WORKER_WINDOW_KIND = "worker-native";

/** The columns added after `backup_runs` first shipped, in order. `CREATE
 * TABLE IF NOT EXISTS` leaves an existing table as it was, so each is added
 * by hand there (same pattern as the ledger). */
const ADDED_COLUMNS: ReadonlyArray<readonly [name: string, ddl: string]> = [
  ["platform", "TEXT"],
  ["window_kind", "TEXT"],
  ["window_ms", "INTEGER"],
  ["settled", "INTEGER"],
  ["planned", "INTEGER"],
  ["queued", "INTEGER"],
  ["staging_ms", "INTEGER"],
  ["outcome", "TEXT"],
];

// The runs are a table in the ledger's file, wherever that is.
const db = openBackupDatabase;

// Monotonic counter for id uniqueness within a run of the process - avoids
// Math.random() collisions when two runs land in the same second.
let seq = 0;

/** How many past runs the table keeps (and therefore the most the feed can
 * page through). Background wakes are kept separately, to the same number:
 * one night can bring dozens, and they would push the real runs out. */
export const HISTORY_RETAINED = 100;

export async function openHistory(): Promise<void> {
  const d = await db();
  await d.execAsync(
    `CREATE TABLE IF NOT EXISTS backup_runs (
       id TEXT PRIMARY KEY,
       workspace_name TEXT,
       uploaded INTEGER NOT NULL DEFAULT 0,
       deduped INTEGER NOT NULL DEFAULT 0,
       skipped_large INTEGER NOT NULL DEFAULT 0,
       failed INTEGER NOT NULL DEFAULT 0,
       at INTEGER NOT NULL,
       platform TEXT, window_kind TEXT, window_ms INTEGER,
       settled INTEGER, planned INTEGER, queued INTEGER, staging_ms INTEGER, outcome TEXT
     );`,
  );
  const cols = await d.getAllAsync<{ name: string }>(`PRAGMA table_info(backup_runs);`);
  for (const [name, ddl] of ADDED_COLUMNS) {
    if (cols.some((c) => c.name === name)) continue;
    try {
      await d.execAsync(`ALTER TABLE backup_runs ADD COLUMN ${name} ${ddl};`);
    } catch {
      // A failed migration costs a column on the activity feed, not the run:
      // recordBackupRun is awaited at the end of every backup.
    }
  }
}

export async function recordBackupRun(r: Omit<BackupRunRecord, "id">): Promise<void> {
  await openHistory();
  const d = await db();
  seq += 1;
  const id = `run_${r.at}_${seq}`;
  await d.runAsync(
    `INSERT INTO backup_runs (id, workspace_name, uploaded, deduped, skipped_large, failed, at,
       platform, window_kind, window_ms, settled, planned, queued, staging_ms, outcome)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, r.workspace_name, r.uploaded, r.deduped, r.skipped_large, r.failed, r.at,
    r.platform ?? null, r.window_kind ?? null, r.window_ms ?? null, r.settled ?? null, r.planned ?? null,
    r.queued ?? null, r.staging_ms ?? null, r.outcome ?? null,
  );
  // Bounded history: the activity feed pages through what is kept here; a year
  // of hourly runs must not grow the table (and the app's disk footprint)
  // forever.
  const sameKind = r.window_kind == null ? "window_kind IS NULL" : "window_kind IS NOT NULL";
  await d.runAsync(
    `DELETE FROM backup_runs WHERE ${sameKind}
       AND id NOT IN (SELECT id FROM backup_runs WHERE ${sameKind} ORDER BY at DESC LIMIT ?)`,
    HISTORY_RETAINED,
  );
}

/**
 * Newest first. The default is the whole retained table: the activity feed
 * pages through these client-side (six at a time), so cutting the read at 30
 * would silently hide two thirds of the runs the device still has.
 */
export async function getBackupHistory(limit = HISTORY_RETAINED * 2): Promise<BackupRunRecord[]> {
  await openHistory();
  const d = await db();
  return d.getAllAsync<BackupRunRecord>(`SELECT * FROM backup_runs ORDER BY at DESC LIMIT ?`, limit);
}

/** What Android's worker did by itself since JS last had a worker window: the
 * runs in between ended without telling anyone. Null when there were none. */
export async function nativeRunsSinceWindow(): Promise<{ uploaded: number; deduped: number; failed: number; ms: number } | null> {
  await openHistory();
  const d = await db();
  const row = await d.getFirstAsync<{ runs: number; uploaded: number; deduped: number; failed: number; ms: number }>(
    `SELECT COUNT(*) AS runs, COALESCE(SUM(uploaded), 0) AS uploaded, COALESCE(SUM(deduped), 0) AS deduped,
            COALESCE(SUM(failed), 0) AS failed, COALESCE(SUM(window_ms), 0) AS ms
       FROM backup_runs
      WHERE window_kind = ? AND rowid > COALESCE((SELECT MAX(rowid) FROM backup_runs WHERE window_kind = 'worker'), 0)`,
    NATIVE_WORKER_WINDOW_KIND,
  );
  return row && row.runs > 0 ? { uploaded: row.uploaded, deduped: row.deduped, failed: row.failed, ms: row.ms } : null;
}

/** The kinds of run the history holds, in alphabetical order. Runs without a
 * kind (the user's own) have none to list. */
export async function listWindowKinds(): Promise<string[]> {
  await openHistory();
  const d = await db();
  const rows = await d.getAllAsync<{ window_kind: string }>(
    `SELECT DISTINCT window_kind FROM backup_runs WHERE window_kind IS NOT NULL ORDER BY window_kind`,
  );
  return rows.map((r) => r.window_kind);
}

/** Account purge (sign-out): run history is not account-scoped, so it must
 * be wiped wholesale or the next account would see this account's runs. */
export async function clearHistory(): Promise<void> {
  await openHistory();
  const d = await db();
  await d.runAsync(`DELETE FROM backup_runs`);
}
