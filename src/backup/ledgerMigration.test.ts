/**
 * The ledger of an install that ran the previous build, opened by this one.
 * Real SQLite (Node's), not the hand-written fake: what is asserted here is
 * the DDL SQLite accepted and the rows the heal statement actually changed.
 */
const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => mockDb.current),
}));
jest.mock("@/api", () => ({
  apiRequest: jest.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    retryAfterS?: number;
    constructor(message: string, status: number, code?: string, retryAfterS?: number) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
      this.retryAfterS = retryAfterS;
    }
  },
}));

import { DatabaseSync } from "node:sqlite";
import { memoryDatabase } from "./testing/memorySqlite";
import { openLedger, healPlatformErrors, listPlannable, countByStatus, requeueToPending, resetForRetry, markQueued, listOwed, oldestOwedCreatedAt, seedAssets, setStatus, setStagedPath, bumpAttempts, getAsset, setNeedsDownload, listUnclassified, setClassified, RECLASSIFY_AFTER_MS, getScanProgress, setScanProgress, clearScanProgress, clearLedger, WAIT_LIMIT, WAIT_LIMIT_AGE_MS } from "./ledger";
import { PLATFORM_ERROR_PATTERNS, PLATFORM_ERROR_I18N } from "./transport/outcomes";
import { t } from "@/lib/i18n";

/** The table as the previous build created it: no hold, link or download columns, no index. */
const PREVIOUS_SCHEMA = `CREATE TABLE IF NOT EXISTS backup_assets (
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
  PRIMARY KEY (workspace_id, local_id)
);`;

const ADDED = ["error_code", "waiting_reason", "waiting_until", "expires_at", "needs_download", "content_type", "wait_count", "first_wait_at", "classified_at", "lease_owner", "lease_until", "ext_job_id", "host_file_id", "uploaded_at"];
const MAX_ATTEMPTS = 5;

interface Row { local_id: string; status: string; attempts: number; last_error: string | null; remote_file_id?: string | null; fingerprint?: string | null }

function insert(db: DatabaseSync, r: Row & { created_at?: number }): void {
  db.prepare(
    `INSERT INTO backup_assets (workspace_id, local_id, filename, size, created_at, fingerprint, status, remote_file_id, attempts, last_error)
     VALUES ('w1', ?, ?, 10, ?, ?, ?, ?, ?, ?)`,
  ).run(r.local_id, `${r.local_id}.jpg`, r.created_at ?? 1, r.fingerprint ?? null, r.status, r.remote_file_id ?? null, r.attempts, r.last_error);
}

function rows(db: DatabaseSync): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const r of db.prepare("SELECT * FROM backup_assets ORDER BY local_id").all() as Record<string, unknown>[]) out[r.local_id as string] = { ...r };
  return out;
}

/** The fixture: three rows the platform failed, three the file failed, two backed up. */
function seedPreviousBuild(db: DatabaseSync): void {
  db.exec(PREVIOUS_SCHEMA);
  insert(db, { local_id: "p403", status: "error", attempts: MAX_ATTEMPTS, last_error: "HTTP 403" });
  insert(db, { local_id: "ptask", status: "error", attempts: MAX_ATTEMPTS, last_error: "task missing after relaunch" });
  insert(db, { local_id: "ptimeout", status: "error", attempts: MAX_ATTEMPTS, last_error: "The request timed out." });
  insert(db, { local_id: "gempty", status: "error", attempts: MAX_ATTEMPTS, last_error: "This file is empty on this device" });
  insert(db, { local_id: "gquota", status: "error", attempts: MAX_ATTEMPTS, last_error: "Storage limit reached" });
  insert(db, { local_id: "gsize", status: "error", attempts: MAX_ATTEMPTS, last_error: "size mismatch (local 10, server 7)" });
  insert(db, { local_id: "u1", status: "uploaded", attempts: 1, last_error: null, remote_file_id: "file_1", fingerprint: "fp1" });
  // An uploaded row whose last try before success was a platform failure.
  insert(db, { local_id: "u2", status: "uploaded", attempts: 2, last_error: "HTTP 403", remote_file_id: "file_2", fingerprint: "fp2" });
}

// One database for the file: the ledger module keeps the handle it opened
// first, as the app does, so the specs below run in order on the same install.
const db = new DatabaseSync(":memory:");
seedPreviousBuild(db);
mockDb.current = memoryDatabase(db);

const columns = (): string[] => (db.prepare("PRAGMA table_info(backup_assets)").all() as { name: string }[]).map((c) => c.name);
const indexes = (): string[] => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'backup_assets'").all() as { name: string }[]).map((i) => i.name);

describe("a ledger from the previous build, opened by this one", () => {
  it("gains the additive columns and the planner's index, and keeps every row", async () => {
    for (const c of ADDED) expect(columns()).not.toContain(c);
    const before = rows(db);

    await openLedger();

    for (const c of ADDED) expect(columns()).toContain(c);
    expect(indexes()).toContain("backup_assets_plan");
    const after = rows(db);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    for (const [id, r] of Object.entries(after)) {
      expect(r).toMatchObject(before[id]);
      expect(r).toMatchObject({ error_code: null, waiting_reason: null, waiting_until: null, expires_at: null, needs_download: 0, content_type: null, wait_count: 0, first_wait_at: null, classified_at: null, lease_owner: null, lease_until: null, ext_job_id: null, host_file_id: null, uploaded_at: null });
    }
    expect(await getScanProgress("w1")).toBeNull();
    // Opening again is a no-op: no duplicate column, no second index.
    await expect(openLedger()).resolves.toBeUndefined();
    expect(columns().filter((c) => c === "needs_download")).toHaveLength(1);
  });

  it("the heal releases exactly the three platform failures and changes no uploaded row", async () => {
    await openLedger();
    const before = rows(db);
    const patterns = [...PLATFORM_ERROR_PATTERNS, ...PLATFORM_ERROR_I18N.map(({ key, values }) => t(key as never, values))];

    const healed = await healPlatformErrors(patterns, { workspaceId: "w1", minAttempts: MAX_ATTEMPTS });

    expect(healed).toBe(3);
    const after = rows(db);
    for (const id of ["p403", "ptask", "ptimeout"]) {
      expect(after[id]).toMatchObject({ status: "pending", attempts: 0, last_error: null, error_code: null });
    }
    for (const id of ["gempty", "gquota", "gsize"]) expect(after[id]).toEqual(before[id]);
    for (const id of ["u1", "u2"]) expect(after[id]).toEqual(before[id]);
    // The healed rows are plannable again, oldest first; the genuine failures stay out.
    const plannable = (await listPlannable("w1", 10, MAX_ATTEMPTS)).map((r) => r.local_id).sort();
    expect(plannable).toEqual(["p403", "ptask", "ptimeout"]);
    expect(await countByStatus("w1")).toMatchObject({ pending: 3, error: 3, uploaded: 2, waiting: 0 });
    // Running it again heals nothing: there is nothing left that matches.
    expect(await healPlatformErrors(patterns, { workspaceId: "w1", minAttempts: MAX_ATTEMPTS })).toBe(0);
  });
});

describe("a row that only ever waits", () => {
  const wait = (id: string) => requeueToPending("w1", id, "The request timed out.", { charge: false, reason: "transport", code: "transport" });
  let clock: jest.SpyInstance;
  let now = 1_800_000_000_000;
  beforeAll(() => { clock = jest.spyOn(Date, "now").mockImplementation(() => now); });
  afterAll(() => clock.mockRestore());
  const fresh = (id: string) => { insert(db, { local_id: id, status: "pending", attempts: 0, last_error: null }); };

  it("becomes a visible failure after more than the limit of waits spread over a week, and Retry starts the count again", async () => {
    fresh("stuck");
    for (let i = 0; i < WAIT_LIMIT; i += 1) await wait("stuck");
    now += WAIT_LIMIT_AGE_MS;
    // Old enough, but the limit itself is still allowed: the next one is not.
    expect(await getAsset("w1", "stuck")).toMatchObject({ status: "pending", attempts: 0, wait_count: WAIT_LIMIT });
    await wait("stuck");
    expect(await getAsset("w1", "stuck")).toMatchObject({
      status: "error", attempts: 0, last_error: "Gave up after repeated failures", waiting_reason: null,
    });
    // The heal of platform failures does not hand it straight back.
    const patterns = [...PLATFORM_ERROR_PATTERNS, ...PLATFORM_ERROR_I18N.map(({ key, values }) => t(key as never, values))];
    expect(await healPlatformErrors(patterns, { workspaceId: "w1" })).toBe(0);

    expect(await resetForRetry("w1", ["stuck"])).toBe(1);
    expect(await getAsset("w1", "stuck")).toMatchObject({ status: "pending", wait_count: 0, first_wait_at: null });
    await wait("stuck");
    expect(await getAsset("w1", "stuck")).toMatchObject({ status: "pending", wait_count: 1 });
  });

  it("stays waiting through one bad night, however many times it failed", async () => {
    fresh("night");
    for (let i = 0; i < WAIT_LIMIT * 2; i += 1) await wait("night");
    expect(await getAsset("w1", "night")).toMatchObject({ status: "pending", waiting_reason: "transport" });
  });

  it("a Stop or a charged failure is not a wait", async () => {
    fresh("stop");
    await requeueToPending("w1", "stop", "Stopped", { charge: false });
    await requeueToPending("w1", "stop", "refused");
    expect(await getAsset("w1", "stop")).toMatchObject({ wait_count: 0, first_wait_at: null, attempts: 1 });
  });

  it("remembers the type a job was queued with", async () => {
    fresh("typed");
    await markQueued("w1", "typed", { sessionId: "s", jobId: "s", stagedPath: "/s/t", fingerprint: null, size: 1, expiresAt: 5, contentType: "image/heic" });
    expect(await getAsset("w1", "typed")).toMatchObject({ status: "queued", content_type: "image/heic", expires_at: 5 });
  });
});

describe("what is still owed", () => {
  it("listOwed and oldestOwedCreatedAt see pending and retryable failed rows, not held, spent or finished ones", async () => {
    await seedAssets("owed", ["done", "spent", "held", "failed", "fresh"].map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: i + 1 })));
    await setStatus("owed", "done", "uploaded", { remoteFileId: "f" });
    for (let i = 0; i < 5; i += 1) await bumpAttempts("owed", "spent", "x", "unreadable");
    await requeueToPending("owed", "held", "busy", { charge: false, reason: "busy", until: 10_000 });
    await setStatus("owed", "failed", "error", { lastError: "x", incAttempts: true });

    expect((await listOwed("owed", 10, 5, 5_000)).map((r) => r.local_id)).toEqual(["fresh", "failed"]);
    // The hold keeps the row out of this run, not out of the watermark's sight.
    expect(await oldestOwedCreatedAt("owed", 100, 5)).toBe(3);
    expect(await oldestOwedCreatedAt("owed", 2, 5)).toBeNull();
    expect(await getAsset("owed", "spent")).toMatchObject({ status: "pending", attempts: 5, error_code: "unreadable" });
  });

  it("a full video slot leaves out videos that need an export, not one already staged", async () => {
    await seedAssets("slot", [{ local_id: "v1", filename: "v1.mov", created_at: 1 }, { local_id: "v2", filename: "v2.mov", created_at: 2 }, { local_id: "p", filename: "p.jpg", created_at: 3 }]);
    await setStagedPath("slot", "v2", "/s/v2");
    expect((await listPlannable("slot", 10, 5, { excludeVideos: true })).map((r) => r.local_id)).toEqual(["v2", "p"]);
  });
});

describe("where the originals are", () => {
  const NOW = 1_900_000_000_000;

  it("asks about pending rows never classified, in the planner's order, and not about staged, paired, spent or finished ones", async () => {
    await seedAssets("cls", ["b", "a", "a#video", "staged", "spent", "done", "tried"].map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: 10 - i })));
    await setStagedPath("cls", "staged", "/s/x");
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) await bumpAttempts("cls", "spent", "x");
    await bumpAttempts("cls", "tried", "x");
    await setStatus("cls", "done", "uploaded", { remoteFileId: "f" });
    expect(await listUnclassified("cls", 10, MAX_ATTEMPTS, NOW)).toEqual(["a", "b", "tried"]);
    expect(await listUnclassified("cls", 1, MAX_ATTEMPTS, NOW)).toEqual(["a"]);
  });

  it("records the answer, keeps short windows off iCloud originals, and asks again after a week", async () => {
    await setClassified("cls", [{ localId: "a", local: true }, { localId: "b", local: false }], NOW);
    expect(await getAsset("cls", "a")).toMatchObject({ needs_download: 0, classified_at: NOW });
    expect(await getAsset("cls", "b")).toMatchObject({ needs_download: 1, classified_at: NOW });
    expect(await listUnclassified("cls", 10, MAX_ATTEMPTS, NOW)).toEqual(["tried"]);
    const short = (await listPlannable("cls", 10, MAX_ATTEMPTS, { excludeNeedsDownload: true, now: NOW })).map((r) => r.local_id);
    expect(short).toContain("a");
    expect(short).not.toContain("b");
    expect(await listUnclassified("cls", 10, MAX_ATTEMPTS, NOW + RECLASSIFY_AFTER_MS - 1)).toEqual(["tried"]);
    expect(await listUnclassified("cls", 10, MAX_ATTEMPTS, NOW + RECLASSIFY_AFTER_MS)).toEqual(["a", "b", "tried"]);
  });

  it("asks again when staging found the original missing, and keeps the answer when the download came through", async () => {
    await setNeedsDownload("cls", ["a"], true);
    expect(await getAsset("cls", "a")).toMatchObject({ needs_download: 1, classified_at: null });
    expect(await listUnclassified("cls", 10, MAX_ATTEMPTS, NOW)).toEqual(["a", "tried"]);
    await setNeedsDownload("cls", ["b"], false);
    expect(await getAsset("cls", "b")).toMatchObject({ needs_download: 0, classified_at: NOW });
  });
});

describe("the position of a full reconcile", () => {
  it("survives between runs, keeps its start and total, and is cleared per workspace", async () => {
    await setScanProgress("w1", { cursor: "c1", total: 900 }, 1_000);
    await setScanProgress("w2", { cursor: null }, 1_500);
    await setScanProgress("w1", { cursor: "c2" }, 2_000);
    expect(await getScanProgress("w1")).toEqual({ workspace_id: "w1", cursor: "c2", started_at: 1_000, updated_at: 2_000, total: 900 });
    expect(await getScanProgress("w2")).toEqual({ workspace_id: "w2", cursor: null, started_at: 1_500, updated_at: 1_500, total: null });
    await clearScanProgress("w1");
    expect(await getScanProgress("w1")).toBeNull();
    expect(await getScanProgress("w2")).not.toBeNull();
    await clearScanProgress();
    expect(await getScanProgress("w2")).toBeNull();
  });

  it("goes with the ledger on sign-out", async () => {
    await setScanProgress("w1", { cursor: "c1" }, 1_000);
    await clearLedger();
    expect(await getScanProgress("w1")).toBeNull();
    expect(Object.keys(rows(db))).toEqual([]);
  });
});
