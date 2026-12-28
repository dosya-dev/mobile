import * as SQLite from "expo-sqlite";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";
import { t, stripBidi } from "@/lib/i18n";
import { appGroupContainerPathSafe, photosUploadExtensionAvailableSafe, withLedgerAwake } from "../../modules/dosya-background-upload";
import { ledgerHandoffSafe } from "../../modules/dosya-backup-service/ledgerHandoff";

export type AssetStatus = "pending" | "queued" | "uploaded" | "skipped_large" | "error";

/** Who is working on a pending row: the app, the photo library's upload
 * extension on iOS, which runs in a process of its own, or the native part of
 * Android's backup worker. */
export type LeaseOwner = "app" | "ext" | "worker";

export interface LedgerRow {
  workspace_id: string;
  local_id: string;
  filename: string;
  size: number;
  created_at: number;
  fingerprint: string | null;
  status: AssetStatus;
  remote_file_id: string | null;
  attempts: number;
  last_error: string | null;
  mp_session: string | null;
  /**
   * 1 once this still has been asked whether it is a Live Photo (and its
   * paired video scheduled if so). Stills uploaded before pairing existed
   * carry 0, which is what the orchestrator's backfill looks for. Optional
   * because rows read before the column migration ran lack it.
   */
  pair_checked?: number;
  /** Set together while a job is in flight (status `queued`); cleared back to
   * null on `requeueToPending`. Optional for the same reason as pair_checked:
   * rows read before the column migration ran lack them. */
  session_id?: string | null;
  job_id?: string | null;
  staged_path?: string | null;
  /** The short code of the last failure (`classifyOutcome`'s reason), beside
   * the translated `last_error` sentence. Optional like the columns above. */
  error_code?: string | null;
  /** Why a pending row is held and until when (epoch ms). A row with a reason
   * is shown as "waiting"; one with `waiting_until` in the future is left out
   * of planning until then. Both are cleared when the row is next queued. */
  waiting_reason?: string | null;
  waiting_until?: number | null;
  /** When the queued job's upload link runs out (epoch seconds, as the server
   * sends it). A job deferred past this is re-signed or re-opened, never
   * charged. */
  expires_at?: number | null;
  /** 1 when the original is not on the device and has to be downloaded first:
   * left out of short background windows, picked up by an unbounded run. */
  needs_download?: number;
  /** When the photo library was last asked where the original is (epoch ms);
   * null when it never was, or when staging has since contradicted it. */
  classified_at?: number | null;
  /** The Content-Type the queued job's session was opened with. A re-signed
   * link comes without it, and the upload has to send the same one again. */
  content_type?: string | null;
  /** How often this row went back to pending uncharged, and when the first
   * time was (epoch ms). See WAIT_LIMIT. */
  wait_count?: number;
  first_wait_at?: number | null;
  /** Who has the row in hand and until when (epoch ms). A lease only means
   * something on a `pending` row, and nothing once `lease_until` has passed. */
  lease_owner?: LeaseOwner | null;
  lease_until?: number | null;
  /** Written by the upload extension: the system's id for its job, and the
   * file the server answered with. */
  ext_job_id?: string | null;
  host_file_id?: string | null;
  /** When the system was last known to have the extension's job for the row
   * (epoch ms), null when it has none. Outlives the lease: the extension does
   * not hand over a file a second time while a job for it may still be there. */
  ext_job_seen_at?: number | null;
  /** 1 once the extension could not send the file: it is the app's for good. */
  host_excluded?: number;
  /** When the row became `uploaded` (epoch ms). Null on rows finished before
   * the column existed. */
  uploaded_at?: number | null;
}

/** `error_code` of a row the extension could not send because the file is
 * over the single-request limit. The row is pending and free: the app sends
 * it in parts. The code goes with the next status change; what keeps the
 * extension away from then on is `host_excluded`. */
export const TOO_LARGE_FOR_HOST_CODE = "too_large_for_host";

/** A pending row with a reason is "waiting" until `waiting_until` passes (or
 * for good, until it is queued again, when there is no time). Derived, never
 * stored as a status: every reader of `status` keeps seeing `pending`. */
export type DerivedStatus = AssetStatus | "waiting";
export type StatusCounts = Record<AssetStatus, number> & {
  /** Pending rows held for a reason (see DerivedStatus); counted inside `pending` too. */
  waiting: number;
  /** The reason most of the waiting rows share, null when none waits. */
  waitingReason: string | null;
  /** Pending rows whose original has to be downloaded first (needs_download). */
  needsDownload: number;
  /** Pending rows the upload extension has handed to the system; counted
   * inside `pending` too. */
  leasedByExtension: number;
  /** Pending rows Android's worker has in hand; counted inside `pending` too. */
  leasedByWorker: number;
};

const DB_NAME = "backup.db";
/** Where the ledger lives inside the app group container. */
export const APP_GROUP_LEDGER_DIR = "Library/backup";
/** How long a statement waits for the other process to finish its write. */
const BUSY_TIMEOUT_MS = 5_000;
const SIDE_FILES = ["-wal", "-shm", "-journal"] as const;

let dbP: Promise<SQLite.SQLiteDatabase> | null = null;
let shared = false;
function db() {
  if (!dbP) {
    const p = openAtHome();
    // A failed open must not be cached, or every later call fails with it.
    p.catch(() => { if (dbP === p) dbP = null; });
    dbP = p;
  }
  return dbP;
}

/**
 * The one handle to backup.db. Everything in the app that keeps a table in
 * that file opens it through here: a second open by name could run before the
 * move below and hold the old file, or after it and create an empty one.
 */
export function openBackupDatabase(): Promise<SQLite.SQLiteDatabase> {
  return db();
}

/** Whether the ledger is in the app group container, where the upload
 * extension can reach it. False on Android, on an iOS without the extension,
 * on a binary without the native function, and while the move has not
 * succeeded: the extension has nothing to work from then, and must stay off. */
export async function isLedgerShared(): Promise<boolean> {
  await db();
  return shared;
}

/**
 * Where Android's worker finds the ledger, as a plain path. Null on iOS, where
 * nothing but this file needs to know, and when expo-sqlite does not say.
 */
export function androidLedgerPath(): string | null {
  if (Platform.OS !== "android") return null;
  const dir = SQLite.defaultDatabaseDirectory as string | null | undefined;
  return dir ? `${dir.replace(/^file:\/\//, "").replace(/\/+$/, "")}/${DB_NAME}` : null;
}

async function openAtHome(): Promise<SQLite.SQLiteDatabase> {
  shared = false;
  // Android's worker opens the same file with the system's SQLite, a second
  // copy of the library in this process. Either copy closing the file drops
  // the other's locks, which can damage it, so the two never have it open at
  // the same time: this waits until the worker has closed it for good.
  const handedOver = await ledgerHandoffSafe();
  const container = appGroupContainerPathSafe();
  if (!container) {
    const d = await SQLite.openDatabaseAsync(DB_NAME);
    if (handedOver) await dropWorkerLeases(d);
    return d;
  }
  const dir = `${container.replace(/\/+$/, "")}/${APP_GROUP_LEDGER_DIR}`;
  // Outside the fallback on purpose: once the ledger has moved, opening the
  // old place instead would start a second, empty one. It moves only on a
  // phone that has the extension: nobody else is there to share it with, and
  // iOS ends an app it suspends while a file in the container is locked.
  if (!(await fileExists(`${dir}/${DB_NAME}`)) && !(photosUploadExtensionAvailableSafe() && (await moveLedgerTo(dir)))) {
    return await SQLite.openDatabaseAsync(DB_NAME);
  }
  const d = await withLedgerAwake(async () => {
    const opened = await SQLite.openDatabaseAsync(DB_NAME, {}, dir);
    await opened.execAsync(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    try {
      await opened.execAsync(`PRAGMA journal_mode = WAL;`);
    } catch {
      // The other process holds the file right now. The mode it has works for
      // two processes as well, only with more waiting; the next open asks again.
    }
    return opened;
  });
  shared = true;
  return keptAwake(d);
}

/** The worker is not running once the file is ours, so a lease it still has is
 * from a run that was killed, and would hide its rows from the app for
 * minutes. */
async function dropWorkerLeases(d: SQLite.SQLiteDatabase): Promise<void> {
  try {
    await d.runAsync(`UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL WHERE lease_owner = 'worker'`);
  } catch {
    // No table or no such column yet: nothing is leased.
  }
}

const STATEMENTS: ReadonlySet<PropertyKey> = new Set(["execAsync", "runAsync", "getAllAsync", "getFirstAsync"]);

/** The handle with every statement run while iOS cannot suspend the app: one
 * suspended in the middle holds a lock on a file in the container, and iOS
 * ends the app for that. */
function keptAwake(d: SQLite.SQLiteDatabase): SQLite.SQLiteDatabase {
  return new Proxy(d, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      const call = (...args: unknown[]): unknown => Reflect.apply(value, target, args);
      return STATEMENTS.has(name) ? (...args: unknown[]) => withLedgerAwake(async () => await call(...args)) : call;
    },
  });
}

function fileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

async function fileExists(path: string): Promise<boolean> {
  return (await FileSystem.getInfoAsync(fileUri(path))).exists;
}

/**
 * Moves an earlier build's ledger into `dir`, once. True when `dir` is where
 * the ledger should be opened: it was moved, or there was none to move.
 *
 * The side files are folded into the database first, so that what moves is
 * one file and the move is one rename: a process that dies at any point finds
 * a complete ledger in one place or the other, never half in each. When that
 * cannot be done the old place stays in use and the next launch tries again.
 */
async function moveLedgerTo(dir: string): Promise<boolean> {
  try {
    await FileSystem.makeDirectoryAsync(fileUri(dir), { intermediates: true });
    const target = `${dir}/${DB_NAME}`;
    // Side files without their database belong to nothing, and SQLite would
    // read them as part of the one about to arrive.
    for (const s of SIDE_FILES) await FileSystem.deleteAsync(fileUri(target + s), { idempotent: true });

    const oldDir = SQLite.defaultDatabaseDirectory as string | null | undefined;
    const old = oldDir ? `${oldDir.replace(/\/+$/, "")}/${DB_NAME}` : null;
    if (!old || !(await fileExists(old))) return true;

    const d = await SQLite.openDatabaseAsync(DB_NAME, { useNewConnection: true });
    try {
      await d.execAsync(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
      await d.execAsync(`PRAGMA wal_checkpoint(TRUNCATE);`);
      await d.execAsync(`PRAGMA journal_mode = DELETE;`);
    } finally {
      await d.closeAsync();
    }
    for (const s of SIDE_FILES) if (await fileExists(old + s)) return false;
    await FileSystem.moveAsync({ from: fileUri(old), to: fileUri(target) });
    return true;
  } catch {
    return false;
  }
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS backup_assets (
  workspace_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  fingerprint TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  remote_file_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  mp_session TEXT,
  pair_checked INTEGER NOT NULL DEFAULT 0,
  session_id TEXT, job_id TEXT, staged_path TEXT,
  error_code TEXT, waiting_reason TEXT, waiting_until INTEGER, expires_at INTEGER,
  needs_download INTEGER NOT NULL DEFAULT 0,
  content_type TEXT, wait_count INTEGER NOT NULL DEFAULT 0, first_wait_at INTEGER,
  classified_at INTEGER,
  lease_owner TEXT, lease_until INTEGER, ext_job_id TEXT, host_file_id TEXT, uploaded_at INTEGER,
  ext_job_seen_at INTEGER, host_excluded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, local_id)
);`;

/**
 * Columns added after the table shape first shipped, in the order they were
 * added. `CREATE TABLE IF NOT EXISTS` leaves an EXISTING table as it was, so
 * each has to be added by hand there (see openLedger).
 */
const ADDED_COLUMNS: ReadonlyArray<readonly [name: string, ddl: string]> = [
  ["pair_checked", "INTEGER NOT NULL DEFAULT 0"],
  ["session_id", "TEXT"],
  ["job_id", "TEXT"],
  ["staged_path", "TEXT"],
  ["error_code", "TEXT"],
  ["waiting_reason", "TEXT"],
  ["waiting_until", "INTEGER"],
  ["expires_at", "INTEGER"],
  ["needs_download", "INTEGER NOT NULL DEFAULT 0"],
  ["content_type", "TEXT"],
  ["wait_count", "INTEGER NOT NULL DEFAULT 0"],
  ["first_wait_at", "INTEGER"],
  ["classified_at", "INTEGER"],
  ["lease_owner", "TEXT"],
  ["lease_until", "INTEGER"],
  ["ext_job_id", "TEXT"],
  ["host_file_id", "TEXT"],
  ["uploaded_at", "INTEGER"],
  ["ext_job_seen_at", "INTEGER"],
  ["host_excluded", "INTEGER NOT NULL DEFAULT 0"],
];

/** Where a full reconcile of the library has got to, one row per workspace. */
const SCAN_PROGRESS_SCHEMA = `CREATE TABLE IF NOT EXISTS backup_scan_progress (
  workspace_id TEXT PRIMARY KEY,
  cursor TEXT,
  started_at INTEGER,
  updated_at INTEGER,
  total INTEGER
);`;

/** What the upload extension remembers between its runs, and reports; and
 * what Android's worker and the app tell each other (WORKER_STATE_KEYS). */
const EXT_STATE_SCHEMA = `CREATE TABLE IF NOT EXISTS backup_ext_state (key TEXT PRIMARY KEY, value TEXT);`;

/** The ids of the folders backups go into, so that Android's worker does not
 * have to look one up. `path` is the full path from the workspace's root. */
const FOLDER_CACHE_SCHEMA = `CREATE TABLE IF NOT EXISTS backup_folder_cache (
  workspace_id TEXT, path TEXT, folder_id TEXT, checked_at INTEGER,
  PRIMARY KEY (workspace_id, path)
);`;

/** A row somebody other than the app has in hand right now. One bound value:
 * now. */
const LEASED_ELSEWHERE = `(COALESCE(lease_owner, 'app') <> 'app' AND COALESCE(lease_until, 0) > ?)`;

/** How long a classification is trusted: the phone moves originals to iCloud
 * and back on its own. */
export const RECLASSIFY_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A wait costs a row no attempt, so a file that only ever fails with an error
 * that looks like the network's would be tried for good with nothing shown.
 * More than this many waits, the first of them at least this long ago, and the
 * row becomes a visible failure. Both have to hold: one bad night can bring
 * fifty timeouts, and a phone left in a drawer for a week brings three.
 */
export const WAIT_LIMIT = 50;
export const WAIT_LIMIT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The planner's query shape: this workspace's pending rows under the attempt
 * cap, oldest first. Without it every plan walked the whole table. */
const PLAN_INDEX = `CREATE INDEX IF NOT EXISTS backup_assets_plan
  ON backup_assets (workspace_id, status, attempts, created_at);`;

export async function openLedger(): Promise<void> {
  const d = await db();
  // Migrate a pre-workspace-scoped table (local_id PRIMARY KEY, no workspace_id):
  // its device-wide dedup state can't be attributed to a workspace, so drop it -
  // the next scan rebuilds per-workspace state and the server fingerprint check
  // prevents any re-upload (only a one-time re-fingerprint of existing assets).
  const cols = await d.getAllAsync<{ name: string }>(`PRAGMA table_info(backup_assets);`);
  const legacy = cols.length > 0 && !cols.some((c) => c.name === "workspace_id");
  if (legacy) {
    await d.execAsync(`DROP TABLE backup_assets;`);
  }
  await d.execAsync(SCHEMA);
  // Additive columns for installs that created the table before they existed.
  // CREATE TABLE IF NOT EXISTS leaves an EXISTING table as it was, so each has
  // to be added by hand there.
  //
  // Only for a table that survived: a fresh install and the legacy path above
  // both just ran CREATE TABLE, which already carries every column - and
  // `cols` was read BEFORE the drop, so trusting it there asked SQLite to add
  // a column it had just created ("duplicate column name"). That rejection
  // came out of openLedger, which every runBackup awaits first, so it broke
  // backup outright.
  if (!legacy && cols.length > 0) {
    for (const [name, ddl] of ADDED_COLUMNS) {
      if (cols.some((c) => c.name === name)) continue;
      try {
        await d.execAsync(`ALTER TABLE backup_assets ADD COLUMN ${name} ${ddl};`);
      } catch {
        // Belt and braces: this runs on the path every backup depends on, so a
        // failed migration degrades (the Live Photo backfill re-probes stills,
        // a hold is not remembered) rather than taking the whole ledger - and
        // the engine - down with it.
      }
    }
  }
  try {
    await d.execAsync(PLAN_INDEX);
  } catch {
    // Same: a missing index costs time, not correctness.
  }
  try {
    await d.execAsync(SCAN_PROGRESS_SCHEMA);
  } catch {
    // Same: without it a full reconcile starts from the beginning each time.
  }
  try {
    await d.execAsync(EXT_STATE_SCHEMA);
  } catch {
    // Same: without it the dashboard does not know about the extension's runs.
  }
  try {
    await d.execAsync(FOLDER_CACHE_SCHEMA);
  } catch {
    // Same: without it each folder is looked up again, and Android's worker
    // leaves its run to the app.
  }
}

/**
 * Record that a still has been checked for a Live Photo pair, so the next
 * scan does not probe it again. Set whether or not a pair was found.
 */
export async function markPairChecked(workspaceId: string, localId: string): Promise<void> {
  const d = await db();
  await d.runAsync(
    `UPDATE backup_assets SET pair_checked = 1 WHERE workspace_id = ? AND local_id = ?`,
    workspaceId, localId,
  );
}

export async function upsertAsset(a: {
  workspace_id: string;
  local_id: string;
  filename: string;
  size: number;
  created_at: number;
}): Promise<void> {
  const d = await db();
  // INSERT OR IGNORE preserves an existing row's status/fingerprint (idempotent scan).
  await d.runAsync(
    `INSERT OR IGNORE INTO backup_assets (workspace_id, local_id, filename, size, created_at) VALUES (?, ?, ?, ?, ?)`,
    a.workspace_id, a.local_id, a.filename, a.size, a.created_at,
  );
}

export async function getAsset(workspaceId: string, localId: string): Promise<LedgerRow | null> {
  const d = await db();
  return (
    (await d.getFirstAsync<LedgerRow>(
      `SELECT * FROM backup_assets WHERE workspace_id = ? AND local_id = ?`,
      workspaceId, localId,
    )) ?? null
  );
}

/**
 * `size` exists because `seedAssets` writes 0: a scan knows an asset's id and
 * date but not its byte count, which is only learned when the file is staged.
 * A row that never gets queued (deduped on the server, over the size cap, or
 * refused) would otherwise keep that 0 forever, and everything that sums sizes
 * (pendingTotals, reclaim) would under-report it. COALESCE so callers that do
 * not know the size leave the stored one alone.
 */
export async function setStatus(
  workspaceId: string,
  localId: string,
  status: AssetStatus,
  extra?: { remoteFileId?: string | null; fingerprint?: string | null; lastError?: string | null; errorCode?: string | null; incAttempts?: boolean; size?: number | null },
): Promise<void> {
  const d = await db();
  // `error_code` is written like `last_error`: what the caller passes, or
  // nothing. A hold ends with any status change, a lease when the row leaves
  // `pending`. A finished row does not become pending again this way: the
  // extension, or Android's worker, may have sent the file while the caller
  // was reading it.
  await d.runAsync(
    `UPDATE backup_assets
       SET status = ?, remote_file_id = COALESCE(?, remote_file_id),
           fingerprint = COALESCE(?, fingerprint), last_error = ?, error_code = ?,
           attempts = attempts + ?, size = COALESCE(?, size),
           waiting_reason = NULL, waiting_until = NULL${status === "pending" ? "" : ", lease_owner = NULL, lease_until = NULL"}${status === "uploaded" ? `, uploaded_at = ${Date.now()}` : ""}
     WHERE workspace_id = ? AND local_id = ?${status === "pending" ? " AND status <> 'uploaded'" : ""}`,
    status, extra?.remoteFileId ?? null, extra?.fingerprint ?? null, extra?.lastError == null ? null : stripBidi(extra.lastError),
    extra?.errorCode ?? null, extra?.incAttempts ? 1 : 0, extra?.size ?? null, workspaceId, localId,
  );
}

export async function setMpSession(workspaceId: string, localId: string, json: string | null): Promise<void> {
  const d = await db();
  await d.runAsync(
    `UPDATE backup_assets SET mp_session = ? WHERE workspace_id = ? AND local_id = ?`,
    json, workspaceId, localId,
  );
}

export async function countByStatus(workspaceId: string | null, now = Date.now()): Promise<StatusCounts> {
  const out: StatusCounts = { pending: 0, queued: 0, uploaded: 0, skipped_large: 0, error: 0, waiting: 0, waitingReason: null, needsDownload: 0, leasedByExtension: 0, leasedByWorker: 0 };
  if (!workspaceId) return out;
  await openLedger(); // ensure backup_assets exists (Backup tab can open before any backup run)
  const d = await db();
  // `pair` flags a Live Photo's paired-video row (livePhotoLedgerId: `<id>#video`).
  // `waiting` is derived (see DerivedStatus): a pending row held for a reason,
  // until its time passes. It is counted INSIDE `pending` as well, so
  // `pending` stays the total the dashboard and the coverage maths rely on.
  const rows = await d.getAllAsync<{ status: AssetStatus; pair: number; waiting: number; n: number }>(
    `SELECT status, (local_id LIKE '%#video') AS pair,
            (status = 'pending' AND waiting_reason IS NOT NULL AND (waiting_until IS NULL OR waiting_until > ?)) AS waiting,
            COUNT(*) AS n
       FROM backup_assets WHERE workspace_id = ? GROUP BY status, pair, waiting`,
    now, workspaceId,
  );
  for (const r of rows) {
    // A paired video is a second row for ONE library item. Counting it as
    // backed up or pending makes every Live Photo worth two on the dashboard
    // (and pushes "uploaded" past the library size). A pair that failed or was
    // too large is still a real outcome the user has to see, so those count.
    if (r.pair && (r.status === "uploaded" || r.status === "pending" || r.status === "queued")) continue;
    out[r.status] += r.n;
    if (r.waiting) out.waiting += r.n;
  }
  if (out.waiting > 0) {
    // The ring names one reason: the one most held rows share.
    const top = await d.getAllAsync<{ reason: string; n: number }>(
      `SELECT waiting_reason AS reason, COUNT(*) AS n FROM backup_assets
        WHERE workspace_id = ? AND status = 'pending' AND waiting_reason IS NOT NULL
          AND (waiting_until IS NULL OR waiting_until > ?)
        GROUP BY waiting_reason ORDER BY n DESC LIMIT 1`,
      workspaceId, now,
    );
    out.waitingReason = top[0]?.reason ?? null;
  }
  if (out.pending > 0) {
    const dl = await d.getAllAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM backup_assets
        WHERE workspace_id = ? AND status = 'pending' AND COALESCE(needs_download, 0) <> 0
          AND local_id NOT LIKE '%#video'`,
      workspaceId,
    );
    out.needsDownload = dl[0]?.n ?? 0;
    const held = await d.getAllAsync<{ owner: string; leased: number }>(
      `SELECT lease_owner AS owner, COUNT(*) AS leased FROM backup_assets
        WHERE workspace_id = ? AND status = 'pending' AND ${LEASED_ELSEWHERE}
          AND local_id NOT LIKE '%#video'
        GROUP BY lease_owner`,
      workspaceId, now,
    );
    for (const h of held) {
      if (h.owner === "ext") out.leasedByExtension = h.leased;
      else if (h.owner === "worker") out.leasedByWorker = h.leased;
    }
  }
  return out;
}

/**
 * What is still waiting to be backed up, and how big it is.
 *
 * For spec §5.9's `backup_failed`, whose body is "{pendingCount} item(s)
 * ({pendingSize}) is/are waiting". Read from the LEDGER rather than from the
 * upload store on purpose: the store holds only what the paused run had in
 * hand - a few hundred items under backpressure - while the honest answer to
 * "what has not been backed up" is every asset this workspace has scanned and
 * not yet sent.
 *
 * `error` counts with `pending`: a failed asset re-enters the next run, so from
 * the reader's point of view it is still waiting. `queued` counts too: it has
 * a job in flight, not a completed upload.
 */
export async function pendingTotals(workspaceId: string | null): Promise<{ count: number; bytes: number }> {
  if (!workspaceId) return { count: 0, bytes: 0 };
  await openLedger();
  const d = await db();
  const row = await d.getFirstAsync<{ n: number; bytes: number | null }>(
    `SELECT COUNT(*) AS n, SUM(size) AS bytes FROM backup_assets
     WHERE workspace_id = ? AND status IN ('pending', 'queued', 'error')`,
    workspaceId,
  );
  return { count: row?.n ?? 0, bytes: row?.bytes ?? 0 };
}

/** Ledger rows for a whole scan, metadata only (size 0 until staged). Lets the
 * dashboard count down from the first second and the planner pick from the
 * whole library rather than from what one throttled scan reached. */
export async function seedAssets(workspaceId: string, assets: { local_id: string; filename: string; created_at: number }[]): Promise<void> {
  if (assets.length === 0) return;
  const d = await db();
  for (let i = 0; i < assets.length; i += 200) {
    const chunk = assets.slice(i, i + 200);
    await d.runAsync(
      `INSERT OR IGNORE INTO backup_assets (workspace_id, local_id, filename, size, created_at) VALUES ${chunk.map(() => "(?, ?, ?, 0, ?)").join(",")}`,
      ...chunk.flatMap((a) => [workspaceId, a.local_id, a.filename, a.created_at]),
    );
  }
}

/**
 * Pending rows this workspace can still plan a job for: not past the retry
 * cap, oldest first.
 *
 * A Live Photo's paired video (`<localId>#video`) is included. It is first
 * staged alongside its still, but once it has a row of its own it retries like
 * any other asset - and excluding it here meant a pair whose job failed went
 * back to `pending` and was then never planned again.
 *
 * `attempts ASC` comes FIRST, before the date: a row that keeps failing (an
 * iCloud original that will not download, a corrupt asset) would otherwise sit
 * at the head of the date order and occupy a slot in every batch forever,
 * while the rows behind it never got planned at all. Sorting the tried ones to
 * the back makes every batch spend its slots on assets that have not been
 * tried yet, and retires the stuck ones at the attempt cap.
 */
export async function listPlannable(
  workspaceId: string, limit: number, maxAttempts: number,
  opts: { excludeVideos?: boolean; excludeNeedsDownload?: boolean; now?: number } = {},
): Promise<LedgerRow[]> {
  await openLedger();
  const d = await db();
  const now = opts.now ?? Date.now();
  // With the video slot full the native side refuses every video as "busy",
  // and a run of videos at the head of the date order would then fill the
  // whole batch with refusals while the photos behind them waited. A Live
  // Photo's motion half (`#video`) is a few MB and is never refused, and a
  // video that already has its staged copy needs no slot any more.
  const videoFilter = opts.excludeVideos
    ? `AND (staged_path IS NOT NULL OR local_id LIKE '%#video' OR NOT (${VIDEO_EXTENSIONS.map(() => "lower(filename) LIKE ?").join(" OR ")}))`
    : "";
  // A short background window cannot wait for an iCloud download; an
  // unbounded run (the app open, a charge window) can.
  const downloadFilter = opts.excludeNeedsDownload ? "AND COALESCE(needs_download, 0) = 0" : "";
  // Rows that already have a staged copy come first whatever their attempt
  // count: the export was paid for by an earlier window, queueing them costs
  // nothing. A row under a timed hold is left out until its time passes, and
  // so is one the extension or Android's worker has in hand.
  return await d.getAllAsync<LedgerRow>(
    `SELECT * FROM backup_assets
      WHERE workspace_id = ? AND status = 'pending' AND attempts < ?
        AND (waiting_until IS NULL OR waiting_until <= ?) AND NOT ${LEASED_ELSEWHERE} ${downloadFilter} ${videoFilter}
      ORDER BY (staged_path IS NOT NULL) DESC, attempts ASC, created_at ASC, local_id ASC LIMIT ?`,
    workspaceId, maxAttempts, now, now, ...(opts.excludeVideos ? VIDEO_EXTENSIONS.map((e) => `%.${e}`) : []), limit,
  );
}

/** Same list as BackgroundUploadStore.videoExtensions on the native side. */
const VIDEO_EXTENSIONS = ["mov", "mp4", "m4v", "3gp", "avi", "mkv", "hevc"];

/**
 * Charges a failed try to a row that must STAY plannable.
 *
 * `setStatus(..., "error")` cannot be used for this: `listPlannable` selects
 * `pending` only, so an `error` row leaves the queue for good and is only
 * released by the failed-items screen. A staging failure is not that - the
 * asset may well read next time (an iCloud original still downloading) - but
 * it must still cost an attempt, or a permanently unreadable row is planned,
 * fails and is planned again in an endless loop.
 */
export async function bumpAttempts(workspaceId: string, localId: string, lastError: string, code: string | null = null): Promise<void> {
  const d = await db();
  await d.runAsync(
    `UPDATE backup_assets SET attempts = attempts + 1, last_error = ?, error_code = ?
      WHERE workspace_id = ? AND local_id = ?`,
    stripBidi(lastError), code, workspaceId, localId,
  );
}

/**
 * The capture time of the oldest row at or before `upTo` that is still to be
 * sent: pending, or failed with tries left. Null when there is none. The
 * in-process engine plans from an incremental scan, so its watermark must not
 * pass such a row, or no scan finds it again until the next full one.
 */
export async function oldestOwedCreatedAt(workspaceId: string, upTo: number, maxAttempts: number): Promise<number | null> {
  await openLedger();
  const d = await db();
  const row = await d.getFirstAsync<{ at: number | null }>(
    `SELECT MIN(created_at) AS at FROM backup_assets
      WHERE workspace_id = ? AND status IN ('pending', 'error') AND attempts < ? AND created_at <= ?`,
    workspaceId, maxAttempts, upTo,
  );
  return row?.at ?? null;
}

/**
 * Rows the in-process engine still owes, oldest first: pending, or failed
 * with tries left, and neither under a timed hold nor in the hands of the
 * extension or Android's worker. An incremental scan looks only
 * past its watermark, so a row an earlier run opened and did not finish (the
 * window closed, the pump failed it) is found here rather than there.
 */
export async function listOwed(workspaceId: string, limit: number, maxAttempts: number, now = Date.now()): Promise<LedgerRow[]> {
  await openLedger();
  const d = await db();
  return await d.getAllAsync<LedgerRow>(
    `SELECT * FROM backup_assets
      WHERE workspace_id = ? AND status IN ('pending', 'error') AND attempts < ?
        AND (waiting_until IS NULL OR waiting_until <= ?) AND NOT ${LEASED_ELSEWHERE}
      ORDER BY attempts ASC, created_at ASC, local_id ASC LIMIT ?`,
    workspaceId, maxAttempts, now, now, limit,
  );
}

/** The ids of every row listOwed would list, in its order. For a run that means
 * to go through all of them: a library can have a hundred thousand. */
export async function listOwedIds(workspaceId: string, maxAttempts: number, now = Date.now()): Promise<string[]> {
  await openLedger();
  const d = await db();
  const rows = await d.getAllAsync<{ local_id: string }>(
    `SELECT local_id FROM backup_assets
      WHERE workspace_id = ? AND status IN ('pending', 'error') AND attempts < ?
        AND (waiting_until IS NULL OR waiting_until <= ?) AND NOT ${LEASED_ELSEWHERE}
      ORDER BY attempts ASC, created_at ASC, local_id ASC`,
    workspaceId, maxAttempts, now, now,
  );
  return rows.map((r) => r.local_id);
}

/**
 * Pending rows whose upload Android's worker opened and did not see the end
 * of: the app was opened, or Android stopped the worker, between the file and
 * its registration. The bytes may be stored already.
 */
export async function listStartedUploads(workspaceId: string, limit: number, now = Date.now()): Promise<LedgerRow[]> {
  await openLedger();
  const d = await db();
  return await d.getAllAsync<LedgerRow>(
    `SELECT * FROM backup_assets
      WHERE workspace_id = ? AND status = 'pending' AND session_id IS NOT NULL AND fingerprint IS NOT NULL AND job_id IS NULL
        AND (waiting_until IS NULL OR waiting_until <= ?) AND NOT ${LEASED_ELSEWHERE}
      ORDER BY created_at ASC, local_id ASC LIMIT ?`,
    workspaceId, now, now, limit,
  );
}

/** Nothing of that upload is left to finish: the file is sent as a new one. */
export async function forgetStartedUpload(workspaceId: string, localId: string, sessionId: string): Promise<void> {
  const d = await db();
  await d.runAsync(
    `UPDATE backup_assets SET session_id = NULL, expires_at = NULL WHERE workspace_id = ? AND local_id = ? AND status = 'pending' AND session_id = ?`,
    workspaceId, localId, sessionId,
  );
}

/** The server has the bytes and registers them another time. The upload stays
 * on the row, which nobody sends until then. */
export async function holdStartedUpload(workspaceId: string, localId: string, sessionId: string, reason: string, until: number): Promise<void> {
  const d = await db();
  await d.runAsync(
    `UPDATE backup_assets SET waiting_reason = ?, waiting_until = ? WHERE workspace_id = ? AND local_id = ? AND status = 'pending' AND session_id = ?`,
    reason, until, workspaceId, localId, sessionId,
  );
}

/**
 * Stills that are backed up but have never been asked whether they are Live
 * Photos, newest first.
 *
 * These are invisible to `listPlannable`, which only ever returns `pending`
 * rows: an `uploaded` still is finished as far as the planner is concerned, so
 * without this pass the motion half of every Live Photo backed up before
 * pairing existed is lost for good. Paired-video rows are excluded - a `#video`
 * row is the pair, it does not have one of its own. Ordinary videos are among
 * them unless `stillsOnly`: nobody asks those, so not every one is marked.
 */
export async function listUploadedUnpaired(workspaceId: string, limit: number, opts: { stillsOnly?: boolean } = {}): Promise<LedgerRow[]> {
  await openLedger();
  const d = await db();
  const stills = opts.stillsOnly ? `AND NOT (${VIDEO_EXTENSIONS.map((e) => `lower(filename) LIKE '%.${e}'`).join(" OR ")})` : "";
  return await d.getAllAsync<LedgerRow>(
    `SELECT * FROM backup_assets
      WHERE workspace_id = ? AND status = 'uploaded' AND pair_checked = 0
        AND local_id NOT LIKE '%#video' ${stills}
      ORDER BY created_at DESC LIMIT ?`,
    workspaceId, limit,
  );
}

/** Records that an asset has a background upload job in flight. `expiresAt`
 * is the upload link's life (epoch seconds, from init-batch); a hold the row
 * was under is over, the job is what it was waiting for.
 *
 * False when the row is not to be sent: the extension or Android's worker has
 * it or has finished it (the app was suspended for longer than its own lease),
 * or it is gone.
 * The job must not be enqueued then. */
export async function markQueued(
  workspaceId: string, localId: string,
  q: { sessionId: string; jobId: string; stagedPath: string; fingerprint: string | null; size: number; expiresAt?: number | null; contentType?: string | null },
): Promise<boolean> {
  const d = await db();
  const res = await d.runAsync(
    `UPDATE backup_assets SET status = 'queued', session_id = ?, job_id = ?, staged_path = ?,
        fingerprint = COALESCE(?, fingerprint), size = ?, expires_at = ?, content_type = ?,
        waiting_reason = NULL, waiting_until = NULL, lease_owner = NULL, lease_until = NULL, ext_job_id = NULL
      WHERE workspace_id = ? AND local_id = ? AND status <> 'uploaded' AND NOT (status = 'pending' AND ${LEASED_ELSEWHERE})`,
    q.sessionId, q.jobId, q.stagedPath, q.fingerprint, q.size, q.expiresAt ?? null, q.contentType ?? null, workspaceId, localId, Date.now(),
  );
  return res.changes !== 0;
}

/**
 * Takes pending rows for `owner` until `until` (epoch ms), and answers with
 * the ids it got: the app and the upload extension pick from the same rows in
 * two processes, and one that the other holds, or that is no longer pending,
 * is left out. Work only on the ids returned. Taking a row again extends it.
 */
export async function leaseRows(workspaceId: string, localIds: string[], owner: LeaseOwner, until: number, now = Date.now()): Promise<string[]> {
  if (localIds.length === 0) return [];
  await openLedger();
  const d = await db();
  const got = new Set<string>();
  for (let i = 0; i < localIds.length; i += 100) {
    const chunk = localIds.slice(i, i + 100);
    const rows = await d.getAllAsync<{ local_id: string }>(
      `UPDATE backup_assets SET lease_owner = ?, lease_until = ?
        WHERE workspace_id = ? AND status = 'pending'
          AND (lease_owner IS NULL OR lease_owner = ? OR COALESCE(lease_until, 0) <= ?)
          AND local_id IN (${chunk.map(() => "?").join(",")})
        RETURNING local_id`,
      owner, until, workspaceId, owner, now, ...chunk,
    );
    for (const r of rows) got.add(r.local_id);
  }
  return localIds.filter((id) => got.has(id));
}

/**
 * Lets go of everything `owner` holds, or of one workspace's rows, or of the
 * rows named. For the app at the end of a window, and for the extension's
 * rows when it is switched off (it will not come back to renew them). A job
 * the system already has may still arrive; the server knows the file by its
 * fingerprint then. `ext_job_seen_at` stays, so that the extension, switched on
 * again, does not ask for a second one.
 */
export async function releaseLeases(owner: LeaseOwner, scope: { workspaceId?: string; localIds?: string[] } = {}): Promise<number> {
  await openLedger();
  const d = await db();
  const inWorkspace = scope.workspaceId ? " AND workspace_id = ?" : "";
  const base = [owner, ...(scope.workspaceId ? [scope.workspaceId] : [])];
  const sql = `UPDATE backup_assets SET lease_owner = NULL, lease_until = NULL WHERE lease_owner = ?${inWorkspace}`;
  if (!scope.localIds) return (await d.runAsync(sql, ...base)).changes ?? 0;
  let changes = 0;
  for (let i = 0; i < scope.localIds.length; i += 100) {
    const chunk = scope.localIds.slice(i, i + 100);
    changes += (await d.runAsync(`${sql} AND local_id IN (${chunk.map(() => "?").join(",")})`, ...base, ...chunk)).changes ?? 0;
  }
  return changes;
}

/** The keys of `backup_ext_state`. Every value is text; times are epoch ms.
 * The extension keeps no position in the library: it works off the pending
 * rows the app's scans put in the ledger, and finds no new photo itself. */
export const EXT_STATE_KEYS = {
  /** When the extension last ran. */
  lastRunAt: "last_run_at",
  /** How many unfinished jobs the system allows, as it last said. */
  jobLimit: "job_limit",
  /** Jobs the system held for us at the end of the last run. */
  queued: "queued",
  /** Why the extension stopped planning (`host_token`, `host_disabled`), absent
   * while it works. */
  stoppedReason: "stopped_reason",
} as const;
export type ExtStateKey = (typeof EXT_STATE_KEYS)[keyof typeof EXT_STATE_KEYS];

/**
 * What the app and the native part of Android's backup worker tell each other,
 * kept in the same table. Not in EXT_STATE_KEYS: the iOS extension knows none
 * of these.
 */
export const WORKER_STATE_KEYS = {
  /** When JS last had a worker window (epoch ms). Without one for
   * JS_WINDOW_MAX_AGE_MS the worker loads JS whatever is left to do. */
  lastJsWindowAt: "android_js_last_window_at",
  /** "1" once the worker met something only JS can do. */
  jsRequested: "android_js_requested",
} as const;
/** How long the worker may go on without JS: the full look through the
 * library is JS's alone, and JS takes it in a worker window. */
export const JS_WINDOW_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The key of how far the worker has looked for new photos and videos in a
 * workspace: MediaStore's DATE_TAKEN, in ms. */
export function nativeWatermarkKey(workspaceId: string): `android_native_watermark_ms_${string}` {
  return `android_native_watermark_ms_${workspaceId}`;
}

/** The same for its second look, by when a file came to the phone: MediaStore's
 * DATE_ADDED, in ms. */
export function nativeAddedKey(workspaceId: string): `android_native_added_ms_${string}` {
  return `android_native_added_ms_${workspaceId}`;
}

/** The key of until when (epoch ms) the worker leaves a workspace to JS: its
 * server answered that it takes no direct uploads for it. */
export function nativeUnavailableKey(workspaceId: string): `android_native_unavailable_until_${string}` {
  return `android_native_unavailable_until_${workspaceId}`;
}

export type WorkerStateKey =
  | (typeof WORKER_STATE_KEYS)[keyof typeof WORKER_STATE_KEYS]
  | ReturnType<typeof nativeWatermarkKey>
  | ReturnType<typeof nativeAddedKey>
  | ReturnType<typeof nativeUnavailableKey>;

export async function getExtState(key: ExtStateKey | WorkerStateKey): Promise<string | null> {
  await openLedger();
  try {
    const d = await db();
    const rows = await d.getAllAsync<{ value: string | null }>(`SELECT value FROM backup_ext_state WHERE key = ?`, key);
    return rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

/** Null removes the key. */
export async function setExtState(key: ExtStateKey | WorkerStateKey, value: string | null): Promise<void> {
  await openLedger();
  const d = await db();
  if (value === null) await d.runAsync(`DELETE FROM backup_ext_state WHERE key = ?`, key);
  else await d.runAsync(`INSERT INTO backup_ext_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value);
}

/** At the end of a worker window that did its work: whatever the worker asked
 * JS for has been looked at. One that did not leaves the request standing. */
export async function clearJsWindowRequest(): Promise<void> {
  await setExtState(WORKER_STATE_KEYS.jsRequested, null);
}

export async function isJsWindowRequested(): Promise<boolean> {
  return (await getExtState(WORKER_STATE_KEYS.jsRequested)) === "1";
}

/** At the end of a worker window: the worker's day without JS runs from `now`. */
export async function markJsWindow(now = Date.now()): Promise<void> {
  await setExtState(WORKER_STATE_KEYS.lastJsWindowAt, String(now));
}

export async function getLastJsWindowAt(): Promise<number | null> {
  const n = Number(await getExtState(WORKER_STATE_KEYS.lastJsWindowAt));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** How long a cached folder id is used without asking the server again: the
 * folder may have been deleted or renamed meanwhile. */
export const FOLDER_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The id of the folder at `path` ("Mobile Backup/Pixel 9 a1b2c3/Camera
 * Roll/2026/12"), null when it is not known or not known recently. */
export async function getCachedFolder(workspaceId: string, path: string, now = Date.now()): Promise<string | null> {
  await openLedger();
  try {
    const d = await db();
    const rows = await d.getAllAsync<{ folder_id: string | null }>(
      `SELECT folder_id FROM backup_folder_cache WHERE workspace_id = ? AND path = ? AND checked_at > ?`,
      workspaceId, path, now - FOLDER_CACHE_MAX_AGE_MS,
    );
    return rows[0]?.folder_id ?? null;
  } catch {
    return null;
  }
}

/** Null forgets the folder: the server no longer knows it. Best effort: a
 * lost entry costs one lookup. */
export async function putCachedFolder(workspaceId: string, path: string, folderId: string | null, now = Date.now()): Promise<void> {
  await openLedger();
  try {
    const d = await db();
    if (folderId === null) await d.runAsync(`DELETE FROM backup_folder_cache WHERE workspace_id = ? AND path = ?`, workspaceId, path);
    else {
      await d.runAsync(
        `INSERT OR REPLACE INTO backup_folder_cache (workspace_id, path, folder_id, checked_at) VALUES (?, ?, ?, ?)`,
        workspaceId, path, folderId, now,
      );
    }
  } catch {
    // See above.
  }
}

export interface ExtensionProgress {
  lastRunAt: number | null;
  jobLimit: number | null;
  /** Null until the extension has run once. */
  queued: number | null;
  /** Files the extension sent in the last 24 hours, in every workspace. */
  completed24h: number;
  stoppedReason: string | null;
}

/**
 * What the extension has been doing, for the dashboard. Read here and not by
 * native code in the app: that would link a second SQLite into this process
 * against the same file, and either one closing it drops the other's locks.
 */
export async function getExtensionProgress(now = Date.now()): Promise<ExtensionProgress> {
  const num = async (key: ExtStateKey): Promise<number | null> => {
    const raw = await getExtState(key);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const lastRunAt = await num(EXT_STATE_KEYS.lastRunAt);
  const jobLimit = await num(EXT_STATE_KEYS.jobLimit);
  const queued = await num(EXT_STATE_KEYS.queued);
  const stoppedReason = await getExtState(EXT_STATE_KEYS.stoppedReason);
  const d = await db();
  const rows = await d.getAllAsync<{ sent: number }>(
    `SELECT COUNT(*) AS sent FROM backup_assets
      WHERE status = 'uploaded' AND ext_job_id IS NOT NULL AND uploaded_at > ?`,
    now - 24 * 60 * 60 * 1000,
  );
  return { lastRunAt, jobLimit, queued, completed24h: rows[0]?.sent ?? 0, stoppedReason };
}

/**
 * Keeps a staged copy on a row that goes back to (or stays) pending: a window
 * that ended after the export but before the job was queued hands the file to
 * the next window, which `listPlannable` puts first, at zero staging cost.
 * `null` forgets the path (the copy was removed).
 */
export async function setStagedPath(workspaceId: string, localId: string, path: string | null): Promise<void> {
  const d = await db();
  await d.runAsync(
    `UPDATE backup_assets SET staged_path = ? WHERE workspace_id = ? AND local_id = ?`,
    path, workspaceId, localId,
  );
}

/** Staged copies pending rows still hold, so a sweep of the staging folder
 * keeps them (and a sign-out or stop removes them). */
export async function listPendingStagedPaths(workspaceId?: string): Promise<string[]> {
  await openLedger();
  const d = await db();
  const rows = workspaceId
    ? await d.getAllAsync<{ staged_path: string }>(
      `SELECT staged_path FROM backup_assets WHERE workspace_id = ? AND status = 'pending' AND staged_path IS NOT NULL`, workspaceId,
    )
    : await d.getAllAsync<{ staged_path: string }>(
      `SELECT staged_path FROM backup_assets WHERE status = 'pending' AND staged_path IS NOT NULL`,
    );
  return rows.map((r) => r.staged_path);
}

/** Flags originals that are not on the device (`network_required` at
 * staging) so short windows leave them alone; an unbounded run clears it.
 * Raising the flag also forgets the row's classification: staging has just
 * shown it to be out of date, so the library is asked again. */
export async function setNeedsDownload(workspaceId: string, localIds: string[], flag: boolean): Promise<void> {
  if (localIds.length === 0) return;
  const d = await db();
  for (let i = 0; i < localIds.length; i += 100) {
    const chunk = localIds.slice(i, i + 100);
    await d.runAsync(
      `UPDATE backup_assets SET needs_download = ?${flag ? ", classified_at = NULL" : ""} WHERE workspace_id = ? AND local_id IN (${chunk.map(() => "?").join(",")})`,
      flag ? 1 : 0, workspaceId, ...chunk,
    );
  }
}

/**
 * Pending rows whose original has not been located, or not for
 * RECLASSIFY_AFTER_MS, in the order the planner would take them. Left out:
 * rows with a staged copy (nothing left to export) and a Live Photo's
 * `#video` row, whose id is ours and not the photo library's.
 */
export async function listUnclassified(workspaceId: string, limit: number, maxAttempts: number, now = Date.now()): Promise<string[]> {
  await openLedger();
  const d = await db();
  const rows = await d.getAllAsync<{ local_id: string }>(
    `SELECT local_id FROM backup_assets
      WHERE workspace_id = ? AND status = 'pending' AND attempts < ?
        AND staged_path IS NULL AND local_id NOT LIKE '%#video'
        AND (classified_at IS NULL OR classified_at <= ?)
      ORDER BY attempts ASC, created_at ASC, local_id ASC LIMIT ?`,
    workspaceId, maxAttempts, now - RECLASSIFY_AFTER_MS, limit,
  );
  return rows.map((r) => r.local_id);
}

/** Records what the classifier answered: `needs_download` from `local`, and
 * when. Ids it did not answer for are not passed, and stay unclassified. */
export async function setClassified(workspaceId: string, results: { localId: string; local: boolean }[], now = Date.now()): Promise<void> {
  if (results.length === 0) return;
  const d = await db();
  for (const local of [true, false]) {
    const ids = results.filter((r) => r.local === local).map((r) => r.localId);
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      await d.runAsync(
        `UPDATE backup_assets SET needs_download = ?, classified_at = ? WHERE workspace_id = ? AND local_id IN (${chunk.map(() => "?").join(",")})`,
        local ? 0 : 1, now, workspaceId, ...chunk,
      );
    }
  }
}

/** `cursor` is the scanner's page cursor to continue after (null: nothing
 * finished yet). Times are epoch ms. `total` is the library size the scan
 * reported, null when unknown. */
export interface ScanProgress {
  workspace_id: string;
  cursor: string | null;
  started_at: number;
  updated_at: number;
  total: number | null;
}

/** The unfinished full reconcile of a workspace, null when there is none. An
 * unreadable row reads as none: the scan then starts over, which only costs
 * time. The caller decides from `started_at` when one is too old to resume. */
export async function getScanProgress(workspaceId: string): Promise<ScanProgress | null> {
  await openLedger();
  try {
    const d = await db();
    return (await d.getFirstAsync<ScanProgress>(`SELECT * FROM backup_scan_progress WHERE workspace_id = ?`, workspaceId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Saves how far a full reconcile has got. The first call starts it; later
 * ones keep its `started_at`, and its `total` unless a new one is given. Call
 * it after the page's rows are seeded, and `clearScanProgress` at the end.
 * Best effort: a lost save repeats a page, it does not fail the scan.
 */
export async function setScanProgress(workspaceId: string, p: { cursor: string | null; total?: number | null }, now = Date.now()): Promise<void> {
  await openLedger();
  try {
    const d = await db();
    await d.runAsync(
      `INSERT INTO backup_scan_progress (workspace_id, cursor, started_at, updated_at, total) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at,
         total = COALESCE(excluded.total, total)`,
      workspaceId, p.cursor, now, now, p.total ?? null,
    );
  } catch {
    // See above.
  }
}

/** Forgets the saved position: the reconcile finished, or what it was looking
 * for changed. Without a workspace, every one of them. */
export async function clearScanProgress(workspaceId?: string): Promise<void> {
  await openLedger();
  const d = await db();
  if (workspaceId) await d.runAsync(`DELETE FROM backup_scan_progress WHERE workspace_id = ?`, workspaceId);
  else await d.runAsync(`DELETE FROM backup_scan_progress`);
}

/** Looks a batch of jobs up by id, across every workspace - the callback that
 * reports a job's outcome only knows the job id, not which workspace queued
 * it. */
export async function getByJobIds(jobIds: string[]): Promise<LedgerRow[]> {
  if (jobIds.length === 0) return [];
  await openLedger();
  const d = await db();
  const out: LedgerRow[] = [];
  for (let i = 0; i < jobIds.length; i += 100) {
    const chunk = jobIds.slice(i, i + 100);
    out.push(...await d.getAllAsync<LedgerRow>(
      `SELECT * FROM backup_assets WHERE job_id IN (${chunk.map(() => "?").join(",")})`, ...chunk,
    ));
  }
  return out;
}

/** Sends a queued asset back to pending after its job failed, clearing the job
 * bookkeeping so it does not look still-in-flight.
 *
 * `charge` (default true) adds an attempt. Pass false for interruptions that
 * say nothing about the asset - the user pressing Stop, a job iOS dropped
 * over a relaunch, an object the API never registered - or five such
 * interruptions retire a perfectly good photo.
 *
 * `reason` and `until` (epoch ms) put the row in the derived "waiting" state:
 * the dashboard shows why it is held, and with `until` the planner leaves it
 * alone until then. `code` is the short failure code beside the sentence.
 * `keepStaged` leaves the staged copy on the row (see setStagedPath).
 *
 * An uncharged return with a reason is counted, and past WAIT_LIMIT the row
 * becomes an `error` the user can see and retry. */
export async function requeueToPending(
  workspaceId: string,
  localId: string,
  lastError: string,
  opts: { charge?: boolean; reason?: string | null; until?: number | null; code?: string | null; keepStaged?: boolean } = {},
): Promise<void> {
  const d = await db();
  const charge = opts.charge !== false;
  const waited = !charge && opts.reason != null;
  await d.runAsync(
    `UPDATE backup_assets SET status = 'pending', session_id = NULL, job_id = NULL, expires_at = NULL,
        staged_path = ${opts.keepStaged ? "staged_path" : "NULL"},
        waiting_reason = ?, waiting_until = ?, error_code = ?,
        last_error = ?${charge ? ", attempts = attempts + 1" : ""}
        ${waited ? ", wait_count = wait_count + 1, first_wait_at = COALESCE(first_wait_at, ?)" : ""}
      WHERE workspace_id = ? AND local_id = ?`,
    opts.reason ?? null, opts.until ?? null, opts.code ?? null, stripBidi(lastError), ...(waited ? [Date.now()] : []), workspaceId, localId,
  );
  if (!waited) return;
  await d.runAsync(
    `UPDATE backup_assets
        SET status = 'error', last_error = ?, waiting_reason = NULL, waiting_until = NULL, lease_owner = NULL, lease_until = NULL
      WHERE workspace_id = ? AND local_id = ? AND status = 'pending' AND wait_count > ? AND first_wait_at <= ?`,
    t("common.error.gaveUpAfterRepeatedFailures"), workspaceId, localId, WAIT_LIMIT, Date.now() - WAIT_LIMIT_AGE_MS,
  );
}

/**
 * Pending rows past the attempt cap are invisible: listPlannable skips them
 * and the Failed screen lists only `error`. Flip them to `error` so the user
 * sees them and Retry (resetForRetry) can release them. Called by the planner
 * before it picks a batch.
 */
export async function retireExhausted(workspaceId: string, maxAttempts: number): Promise<number> {
  await openLedger();
  const d = await db();
  const res = await d.runAsync(
    `UPDATE backup_assets
        SET status = 'error', last_error = COALESCE(last_error, ?), lease_owner = NULL, lease_until = NULL
      WHERE workspace_id = ? AND status = 'pending' AND attempts >= ?`,
    t("common.error.gaveUpAfterRepeatedFailures"), workspaceId, maxAttempts,
  );
  return res.changes ?? 0;
}

/**
 * Batch point-lookups for a scan batch: one IN query per 100 assets instead of
 * one query per asset - the difference between ~20k and ~200 SQLite round-trips
 * on a full scan of a big library (keeps the hourly background task cheap and
 * inside its iOS execution budget).
 */
export async function getAssetsBulk(workspaceId: string, ids: string[]): Promise<Map<string, LedgerRow>> {
  await openLedger();
  const d = await db();
  const out = new Map<string, LedgerRow>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await d.getAllAsync<LedgerRow>(
      `SELECT * FROM backup_assets WHERE workspace_id = ? AND local_id IN (${chunk.map(() => "?").join(",")})`,
      workspaceId,
      ...chunk,
    );
    for (const r of rows) out.set(r.local_id, r);
  }
  return out;
}

/**
 * Rows in the given statuses, newest first. Powers the failed-items screen,
 * where a permanently-stuck asset finally becomes visible and actionable.
 */
export async function listByStatus(
  workspaceId: string,
  statuses: AssetStatus[],
  limit = 200,
): Promise<LedgerRow[]> {
  // An empty status list must return nothing, not everything - an unguarded
  // `IN ()` would be a syntax error, and "no filter" is the wrong reading.
  if (statuses.length === 0) return [];
  await openLedger();
  const d = await db();
  return await d.getAllAsync<LedgerRow>(
    `SELECT * FROM backup_assets
      WHERE workspace_id = ? AND status IN (${statuses.map(() => "?").join(",")})
      ORDER BY created_at DESC LIMIT ?`,
    workspaceId, ...statuses, limit,
  );
}

/**
 * Releases permanently-failed assets so the next scan picks them up again.
 *
 * Zeroing `attempts` is the part that matters: past MAX_BACKUP_ATTEMPTS the
 * scan skips an asset forever, so clearing the status alone would change
 * nothing.
 *
 * Only `error` rows are reset. A `skipped_large` row would be re-skipped by the
 * very next scan unless the size cap itself changes, so the failed screen sends
 * the user to the cap instead of offering a retry that cannot work.
 */
export async function resetForRetry(workspaceId: string, localIds?: string[]): Promise<number> {
  await openLedger();
  const d = await db();
  const scope = localIds?.length ? ` AND local_id IN (${localIds.map(() => "?").join(",")})` : "";
  const res = await d.runAsync(
    `UPDATE backup_assets
        SET status = 'pending', attempts = 0, last_error = NULL, error_code = NULL,
            waiting_reason = NULL, waiting_until = NULL, wait_count = 0, first_wait_at = NULL
      WHERE workspace_id = ? AND status = 'error'${scope}`,
    workspaceId, ...(localIds ?? []),
  );
  return res.changes ?? 0;
}

/**
 * Releases rows that were retired by the platform, not by the file: an
 * expired upload link, a task that did not survive a relaunch, a timeout, a
 * sweep. Each `patterns` entry is matched case-insensitively inside
 * `last_error` (no wildcards; `instr`, not LIKE). Matching `error` rows go
 * back to pending with zero attempts, like Retry does. Never a blanket reset:
 * a row whose last error names the file stays retired.
 *
 * Only the LAST error text is known per row, so this is a lower bound: a row
 * charged four times by 403s and once by "unreadable" stays where it is.
 *
 * `minAttempts` limits the heal to rows that reached the attempt cap; the
 * default heals every `error` row the patterns name, because a refusal at
 * init-batch retires a row at its first attempt.
 */
export async function healPlatformErrors(
  patterns: string[],
  opts: { workspaceId?: string; minAttempts?: number } = {},
): Promise<number> {
  const needles = [...new Set(patterns.map((p) => p.trim().toLowerCase()).filter((p) => p.length > 0))];
  if (needles.length === 0) return 0;
  await openLedger();
  const d = await db();
  const scope = opts.workspaceId ? " AND workspace_id = ?" : "";
  const res = await d.runAsync(
    `UPDATE backup_assets
        SET status = 'pending', attempts = 0, last_error = NULL, error_code = NULL,
            waiting_reason = NULL, waiting_until = NULL, wait_count = 0, first_wait_at = NULL
      WHERE status = 'error' AND attempts >= ? AND last_error IS NOT NULL${scope}
        AND (${needles.map(() => "instr(lower(last_error), ?) > 0").join(" OR ")})`,
    opts.minAttempts ?? 0, ...(opts.workspaceId ? [opts.workspaceId] : []), ...needles,
  );
  return res.changes ?? 0;
}

/**
 * Assets that are backed up and could be removed from the device to reclaim
 * space, biggest first. Server confirmation happens separately in reclaim.ts -
 * a row here is a candidate, not a decision.
 */
export async function listReclaimable(workspaceId: string): Promise<LedgerRow[]> {
  await openLedger();
  const d = await db();
  return await d.getAllAsync<LedgerRow>(
    `SELECT * FROM backup_assets
      WHERE workspace_id = ? AND status = 'uploaded' AND remote_file_id IS NOT NULL
      ORDER BY size DESC`,
    workspaceId,
  );
}

/**
 * Every workspace this install has rows for.
 *
 * The settings cannot answer this: a workspace taken out of the destination
 * list still has queued rows and staged copies behind them, and deriving the
 * sweep set from the settings left both orphaned - the rows queued forever,
 * the files holding the staging budget until the app was deleted.
 */
export async function distinctWorkspaceIds(): Promise<string[]> {
  await openLedger();
  const d = await db();
  const rows = await d.getAllAsync<{ workspace_id: string }>(`SELECT DISTINCT workspace_id FROM backup_assets`);
  return rows.map((r) => r.workspace_id);
}

/** Drops this workspace's not-yet-started rows. Used when the filters change:
 * rows seeded under the old filters must not keep uploading under the new
 * ones. `queued` rows have a job in flight and are left alone; `uploaded`,
 * `error` and `skipped_large` rows are history and are left alone too. */
export async function deletePending(workspaceId: string): Promise<number> {
  await openLedger();
  const d = await db();
  const res = await d.runAsync(
    `DELETE FROM backup_assets WHERE workspace_id = ? AND status = 'pending'`,
    workspaceId,
  );
  return res.changes ?? 0;
}

/** Account purge (sign-out): wipe every workspace's rows. Server-side
 * fingerprint dedup re-links files on the next sign-in without re-uploading. */
export async function clearLedger(): Promise<void> {
  await openLedger();
  const d = await db();
  await d.runAsync(`DELETE FROM backup_assets`);
  for (const table of ["backup_scan_progress", "backup_ext_state", "backup_folder_cache"]) {
    try {
      await d.runAsync(`DELETE FROM ${table}`);
    } catch {
      // The table could not be created on this install, so it holds nothing.
    }
  }
}
