/**
 * The ledger in the app group container, shared with the photo library's
 * upload extension: the one-time move, and who may take which row. Real SQLite
 * on real files, with a second connection standing in for the extension.
 */
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { extensionStatements } from "./testing/extensionSource";

const mockPaths = { documents: "", container: null as string | null };
const mockFail = { move: false, wal: false, info: false };
const mockOpened: string[] = [];
jest.mock("expo-sqlite", () => ({
  get defaultDatabaseDirectory() { return mockPaths.documents; },
  openDatabaseAsync: jest.fn(async (name: string, _options?: unknown, directory?: string) => {
    const { mkdirSync: mkdir } = jest.requireActual<typeof import("node:fs")>("node:fs");
    const { DatabaseSync: Db } = jest.requireActual<typeof import("node:sqlite")>("node:sqlite");
    const { memoryDatabase } = jest.requireActual<typeof import("./testing/memorySqlite")>("./testing/memorySqlite");
    const dir = directory ?? mockPaths.documents;
    mkdir(dir, { recursive: true });
    mockOpened.push(dir);
    const m = memoryDatabase(new Db(`${dir}/${name}`));
    return {
      ...m,
      execAsync: async (sql: string) => {
        if (mockFail.wal && sql.includes("journal_mode = WAL")) throw new Error("database is locked");
        await m.execAsync(sql);
      },
      closeAsync: async () => m.db.close(),
    };
  }),
}));
jest.mock("expo-file-system/legacy", () => {
  const fs = jest.requireActual<typeof import("node:fs")>("node:fs");
  const path = (uri: string) => { if (!uri.startsWith("file:///")) throw new Error(`not a file URL: ${uri}`); return uri.slice("file://".length); };
  return {
    getInfoAsync: jest.fn(async (uri: string) => {
      if (mockFail.info) throw new Error("unreadable");
      return { exists: fs.existsSync(path(uri)) };
    }),
    makeDirectoryAsync: jest.fn(async (uri: string) => { fs.mkdirSync(path(uri), { recursive: true }); }),
    deleteAsync: jest.fn(async (uri: string) => { fs.rmSync(path(uri), { force: true }); }),
    moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
      if (mockFail.move) throw new Error("not writable");
      fs.renameSync(path(from), path(to));
    }),
  };
});
/** The phone: whether it has the extension, and the statements that ran while it could not be suspended. */
const mockPhone = { extension: true, awake: 0, begun: 0 };
jest.mock("../../modules/dosya-background-upload", () => ({
  appGroupContainerPathSafe: () => mockPaths.container,
  photosUploadExtensionAvailableSafe: () => mockPhone.extension,
  withLedgerAwake: async (statement: () => Promise<unknown>) => {
    mockPhone.awake += 1;
    mockPhone.begun += 1;
    try { return await statement(); } finally { mockPhone.awake -= 1; }
  },
}));
jest.mock("@/api", () => ({ apiRequest: jest.fn(), ApiError: jest.requireActual("@/api/errors").ApiError }));

type Ledger = typeof import("./ledger");
/** The ledger as a new process loads it. */
function boot(): Ledger {
  let m!: Ledger;
  jest.isolateModules(() => { m = jest.requireActual<Ledger>("./ledger"); });
  return m;
}

let root = "";
const connections: DatabaseSync[] = [];
const connect = (file: string): DatabaseSync => { const c = new DatabaseSync(file); connections.push(c); return c; };
const oldFile = () => join(mockPaths.documents, "backup.db");
const newDir = () => join(root, "group", "Library/backup");
const newFile = () => join(newDir(), "backup.db");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ledger-"));
  mockPaths.documents = join(root, "documents", "SQLite");
  mockPaths.container = join(root, "group");
  Object.assign(mockFail, { move: false, wal: false, info: false });
  Object.assign(mockPhone, { extension: true, awake: 0, begun: 0 });
  mockOpened.length = 0;
});
afterEach(() => {
  for (const c of connections.splice(0)) { try { c.close(); } catch { /* closed by the test */ } }
  rmSync(root, { recursive: true, force: true });
});

/** A ledger of the previous build, with a run history beside it in the same file. */
function previousInstall(extra: (db: DatabaseSync) => void = () => {}): void {
  mkdirSync(mockPaths.documents, { recursive: true });
  const db = new DatabaseSync(oldFile());
  db.exec(`CREATE TABLE backup_assets (workspace_id TEXT NOT NULL, local_id TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL,
    fingerprint TEXT, status TEXT NOT NULL DEFAULT 'pending', remote_file_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, mp_session TEXT, PRIMARY KEY (workspace_id, local_id));
    CREATE TABLE backup_runs (id TEXT PRIMARY KEY, at INTEGER);
    INSERT INTO backup_runs VALUES ('r1', 1);
    INSERT INTO backup_assets (workspace_id, local_id, filename, size, created_at) VALUES ('w1', 'a', 'a.jpg', 1, 1);`);
  extra(db);
  db.close();
}

describe("where the ledger lives", () => {
  it("stays where it was, in the mode it was, without a container", async () => {
    mockPaths.container = null;
    previousInstall();
    const l = boot();
    await l.openLedger();
    expect(await l.isLedgerShared()).toBe(false);
    expect(mockOpened).toEqual([mockPaths.documents]);
    expect(await (await l.openBackupDatabase()).getFirstAsync("PRAGMA journal_mode")).toEqual({ journal_mode: "delete" });
  });

  it("stays where it was on an iOS without the extension, and moves once the phone has one", async () => {
    mockPhone.extension = false;
    previousInstall();
    const l = boot();
    await l.openLedger();
    await l.markPairChecked("w1", "a");
    expect(await l.isLedgerShared()).toBe(false);
    expect(mockOpened).toEqual([mockPaths.documents]);
    expect(mockPhone.begun).toBe(0); // nothing in the container, nothing to hold on to
    await (await l.openBackupDatabase()).closeAsync();

    mockPhone.extension = true;
    const next = boot();
    expect(await next.isLedgerShared()).toBe(true);
    expect(await next.getAsset("w1", "a").catch(() => null)).toMatchObject({ pair_checked: 1 });
    await (await next.openBackupDatabase()).closeAsync();

    // For good, even where the extension is gone again: a second ledger would start empty.
    mockPhone.extension = false;
    expect(await boot().isLedgerShared()).toBe(true);
  });

  it("runs every statement of a shared ledger while iOS cannot suspend the app", async () => {
    const l = boot();
    await l.openLedger();
    const d = await l.openBackupDatabase();
    const seen: number[] = [];
    const spy = jest.spyOn(DatabaseSync.prototype, "prepare").mockImplementationOnce(function (this: DatabaseSync, sql: string) {
      seen.push(mockPhone.awake);
      spy.mockRestore();
      return this.prepare(sql);
    });
    await d.getAllAsync("SELECT 1");
    expect(seen).toEqual([1]);
    const before = mockPhone.begun;
    await d.runAsync("DELETE FROM backup_assets");
    await d.execAsync("SELECT 1");
    await d.getFirstAsync("SELECT 1");
    await expect(d.runAsync("not sql")).rejects.toThrow();
    expect(mockPhone.begun).toBe(before + 4);
    expect(mockPhone.awake).toBe(0);
  });

  it("starts in the container on a new install, in WAL with a busy timeout", async () => {
    const l = boot();
    await l.openLedger();
    expect(await l.isLedgerShared()).toBe(true);
    expect(mockOpened).toEqual([newDir()]);
    const d = await l.openBackupDatabase();
    expect(await d.getFirstAsync("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
    expect(await d.getFirstAsync("PRAGMA busy_timeout")).toEqual({ timeout: 5000 });
    expect(existsSync(oldFile())).toBe(false);
  });

  it("moves an earlier ledger once, with every table in the file", async () => {
    previousInstall();
    const l = boot();
    // Two callers at once share the one open.
    await Promise.all([l.openLedger(), l.countByStatus("w1")]);
    expect(await l.isLedgerShared()).toBe(true);
    expect(existsSync(oldFile())).toBe(false);
    expect(await l.getAsset("w1", "a")).toMatchObject({ status: "pending", lease_owner: null });
    expect(await (await l.openBackupDatabase()).getAllAsync("SELECT id FROM backup_runs")).toEqual([{ id: "r1" }]);

    // The next process opens the new place, even with a stray file in the old one.
    writeFileSync(oldFile(), "");
    mockOpened.length = 0;
    const next = boot();
    expect(await next.getAsset("w1", "a").catch(() => null)).not.toBeNull();
    expect(mockOpened).toEqual([newDir()]);
  });

  it("takes along what was still only in the write-ahead log", async () => {
    // As a killed process leaves it: committed rows in -wal, nobody closing.
    previousInstall((db) => db.exec("PRAGMA journal_mode = WAL"));
    const writer = connect(oldFile());
    writer.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO backup_assets (workspace_id, local_id, filename, size, created_at) VALUES ('w1', 'late', 'l.jpg', 1, 2)");
    const crashed = join(root, "crashed");
    mkdirSync(crashed);
    const { copyFileSync } = jest.requireActual<typeof import("node:fs")>("node:fs");
    for (const s of ["", "-wal"]) copyFileSync(oldFile() + s, join(crashed, `backup.db${s}`));
    writer.close();
    rmSync(mockPaths.documents, { recursive: true });
    renameSync(crashed, mockPaths.documents);

    const l = boot();
    await l.openLedger();
    expect(await l.isLedgerShared()).toBe(true);
    expect((await l.listPlannable("w1", 10, 5)).map((r) => r.local_id)).toEqual(["a", "late"]);
    for (const s of ["", "-wal", "-shm"]) expect(existsSync(oldFile() + s)).toBe(false);
  });

  it("does not let side files left in the container touch the ledger that arrives", async () => {
    previousInstall();
    mkdirSync(newDir(), { recursive: true });
    writeFileSync(`${newFile()}-wal`, "stale");
    const l = boot();
    await l.openLedger();
    expect(await l.getAsset("w1", "a")).not.toBeNull();
  });

  it("keeps using the old place when the move fails, and moves next time", async () => {
    previousInstall();
    mockFail.move = true;
    const l = boot();
    await l.openLedger();
    await l.markPairChecked("w1", "a");
    expect(await l.isLedgerShared()).toBe(false);
    expect(existsSync(newFile())).toBe(false);
    await (await l.openBackupDatabase()).closeAsync();

    mockFail.move = false;
    const next = boot();
    await next.openLedger();
    expect(await next.isLedgerShared()).toBe(true);
    expect(await next.getAsset("w1", "a")).toMatchObject({ pair_checked: 1 });
  });

  it("never starts a second ledger when it cannot tell where the first is, and asks again", async () => {
    mockFail.info = true;
    const l = boot();
    await expect(l.openLedger()).rejects.toThrow("unreadable");
    expect(mockOpened).toEqual([]);
    mockFail.info = false;
    await l.openLedger();
    expect(await l.isLedgerShared()).toBe(true);
  });

  it("opens shared even while the other process keeps it from switching to WAL", async () => {
    mockFail.wal = true;
    const l = boot();
    await l.openLedger();
    expect(await l.isLedgerShared()).toBe(true);
  });
});

describe("who has a row", () => {
  const NOW = 1_900_000_000_000;
  const HOUR = 3_600_000;
  const ids = async (l: Ledger, now = NOW) => (await l.listPlannable("w1", 10, 5, { now })).map((r) => r.local_id);
  async function seeded(...local: string[]): Promise<Ledger> {
    const l = boot();
    await l.openLedger();
    await l.seedAssets("w1", local.map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: i + 1 })));
    return l;
  }

  it("the planner leaves out what the extension has, until its lease runs out", async () => {
    const l = await seeded("a", "b", "b#video", "c");
    expect(await l.leaseRows("w1", ["b", "b#video"], "ext", NOW + HOUR, NOW)).toEqual(["b", "b#video"]);
    expect(await ids(l)).toEqual(["a", "c"]);
    expect((await l.listOwed("w1", 10, 5, NOW)).map((r) => r.local_id)).toEqual(["a", "c"]);
    // Still to be sent: it stays in the pending count, and the watermark must not pass it.
    expect(await l.countByStatus("w1", NOW)).toMatchObject({ pending: 3, leasedByExtension: 1 });
    expect(await l.oldestOwedCreatedAt("w1", 2, 5)).toBe(1);
    expect(await ids(l, NOW + HOUR)).toEqual(["a", "b", "b#video", "c"]);
    expect(await l.countByStatus("w1", NOW + HOUR)).toMatchObject({ pending: 3, leasedByExtension: 0 });
  });

  it("the app's own lease does not hide a row from the app", async () => {
    const l = await seeded("a");
    await l.leaseRows("w1", ["a"], "app", NOW + HOUR, NOW);
    expect(await ids(l)).toEqual(["a"]);
    expect(await l.countByStatus("w1", NOW)).toMatchObject({ leasedByExtension: 0 });
  });

  it("only one of two gets a row; the holder can extend, and an old lease can be taken over", async () => {
    const l = await seeded("a", "b", "done");
    await l.setStatus("w1", "done", "uploaded", { remoteFileId: "f" });
    expect(await l.leaseRows("w1", ["a", "done", "unknown"], "app", NOW + HOUR, NOW)).toEqual(["a"]);
    expect(await l.leaseRows("w1", ["b", "a"], "ext", NOW + HOUR, NOW)).toEqual(["b"]);
    expect(await l.leaseRows("w1", ["a"], "app", NOW + 2 * HOUR, NOW)).toEqual(["a"]);
    expect(await l.leaseRows("w1", ["a"], "ext", NOW + 9 * HOUR, NOW + HOUR)).toEqual([]);
    expect(await l.leaseRows("w1", ["a"], "ext", NOW + 9 * HOUR, NOW + 2 * HOUR)).toEqual(["a"]);
    expect(await l.leaseRows("w1", [], "app", NOW, NOW)).toEqual([]);
  });

  it("takes more rows than fit in one statement", async () => {
    const many = Array.from({ length: 250 }, (_, i) => `m${i}`);
    const l = await seeded(...many);
    expect(await l.leaseRows("w1", many, "app", NOW + HOUR, NOW)).toEqual(many);
    expect(await l.releaseLeases("app", { localIds: many })).toBe(250);
  });

  it("a lease ends when the row leaves pending", async () => {
    const l = await seeded("q", "u", "e", "spent", "p");
    await l.leaseRows("w1", ["q", "u", "e", "spent", "p"], "app", NOW + HOUR, NOW);
    await l.markQueued("w1", "q", { sessionId: "s", jobId: "j", stagedPath: "/s", fingerprint: null, size: 1 });
    await l.setStatus("w1", "u", "uploaded", { remoteFileId: "f" });
    await l.setStatus("w1", "e", "error", { lastError: "x" });
    for (let i = 0; i < 5; i += 1) await l.bumpAttempts("w1", "spent", "x");
    await l.retireExhausted("w1", 5);
    await l.setStatus("w1", "p", "pending");
    for (const id of ["q", "u", "e", "spent"]) expect(await l.getAsset("w1", id)).toMatchObject({ lease_owner: null, lease_until: null });
    expect(await l.getAsset("w1", "p")).toMatchObject({ lease_owner: "app", lease_until: NOW + HOUR });
    expect((await l.getAsset("w1", "u"))?.uploaded_at).toBeGreaterThan(0);
    expect((await l.getAsset("w1", "e"))?.uploaded_at).toBeNull();
  });

  it("releases one owner's rows, and only in the scope given", async () => {
    const l = await seeded("a", "b", "c");
    await l.seedAssets("w2", [{ local_id: "a", filename: "a.jpg", created_at: 1 }]);
    await l.leaseRows("w1", ["a"], "app", NOW + HOUR, NOW);
    await l.leaseRows("w1", ["b", "c"], "ext", NOW + HOUR, NOW);
    await l.leaseRows("w2", ["a"], "ext", NOW + HOUR, NOW);
    expect(await l.releaseLeases("ext", { workspaceId: "w1", localIds: ["a", "b"] })).toBe(1);
    expect(await l.releaseLeases("ext", { workspaceId: "w1" })).toBe(1);
    expect(await l.releaseLeases("ext")).toBe(1);
    expect(await l.getAsset("w1", "a")).toMatchObject({ lease_owner: "app" });
  });
});

/**
 * The statements the extension runs, taken from its source, on a connection of
 * its own.
 */
describe("what the extension writes", () => {
  const NOW = Date.now();
  const DAY = 86_400_000;
  const sql = extensionStatements();
  const [EXT_PICK] = sql.lease;
  const [EXT_DONE] = sql.markUploaded;
  const MAX = 95 * 1024 * 1024;
  const tooLarge = (ext: DatabaseSync, id: string) => { for (const q of sql.handBack) ext.prepare(q).run("w1", id); };
  const [EXT_WAIT] = sql.wait;

  async function both(): Promise<{ l: Ledger; ext: DatabaseSync; pick: (n: number) => string[] }> {
    const l = boot();
    await l.openLedger();
    await l.seedAssets("w1", ["a", "b", "c", "d"].map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: i + 1 })));
    const ext = connect(newFile());
    ext.exec("PRAGMA busy_timeout = 5000");
    return { l, ext, pick: (n) => (ext.prepare(EXT_PICK).all(NOW + DAY, "w1", NOW, n, 5, NOW - 7 * DAY, MAX) as { local_id: string }[]).map((r) => r.local_id).sort() };
  }

  it("picks in the planner's order, around the app's rows, staged copies, holds and files too large", async () => {
    const { l, pick } = await both();
    await l.leaseRows("w1", ["a"], "app", NOW + DAY, NOW);
    await l.setStagedPath("w1", "b", "/s/b");
    expect(pick(1)).toEqual(["c"]);
    await l.requeueToPending("w1", "d", "busy", { charge: false, reason: "busy", until: NOW + DAY });
    expect(pick(10)).toEqual([]);
    expect((await l.listPlannable("w1", 10, 5, { now: NOW })).map((r) => r.local_id)).toEqual(["b", "a"]);
  });

  it("a finished file is backed up for the app too, and counted for a day", async () => {
    const { l, ext, pick } = await both();
    pick(1);
    ext.prepare(EXT_DONE).run("file_1", "fp", "job_1", NOW, "w1", "a");
    expect(await l.getAsset("w1", "a")).toMatchObject({ status: "uploaded", remote_file_id: "file_1", host_file_id: "file_1", fingerprint: "fp", ext_job_id: "job_1", uploaded_at: NOW, lease_owner: null });
    await l.setStatus("w1", "b", "uploaded", { remoteFileId: "f" }); // the app's own
    ext.exec(`INSERT INTO backup_ext_state VALUES ('last_run_at', '${NOW}'), ('job_limit', '200'), ('queued', '3')`);
    expect(await l.getExtensionProgress(NOW)).toEqual({ lastRunAt: NOW, jobLimit: 200, queued: 3, completed24h: 1, stoppedReason: null });
    expect((await l.getExtensionProgress(NOW + DAY)).completed24h).toBe(0);
  });

  it("does not finish a row the app has a job for", async () => {
    const { l, ext } = await both();
    await l.markQueued("w1", "a", { sessionId: "s", jobId: "j", stagedPath: "/s", fingerprint: null, size: 1 });
    expect(Number(ext.prepare(EXT_DONE).run("file_1", null, "job_1", NOW, "w1", "a").changes)).toBe(0);
    expect(await l.getAsset("w1", "a")).toMatchObject({ status: "queued", job_id: "j" });
  });

  it("a file over the limit goes to the app at once and is not picked again", async () => {
    const { l, ext, pick } = await both();
    pick(1);
    tooLarge(ext, "a");
    expect((await l.listPlannable("w1", 1, 5, { now: NOW }))[0]).toMatchObject({ local_id: "a", error_code: l.TOO_LARGE_FOR_HOST_CODE, attempts: 0 });
    // The app's own writes take the code away; the row stays the app's.
    await l.setStatus("w1", "a", "pending", { fingerprint: "fp" });
    await l.requeueToPending("w1", "a", "x", { charge: false });
    expect((await l.getAsset("w1", "a"))?.error_code).toBeNull();
    expect(pick(10)).toEqual(["b", "c", "d"]);
  });

  it("does not pick a file known to be over the limit, or one a job may still exist for", async () => {
    const { l, ext, pick } = await both();
    await l.setStatus("w1", "a", "pending", { size: MAX + 1 });
    await l.setStatus("w1", "b", "pending", { size: MAX });
    ext.prepare(sql.markJob[0]).run(NOW - DAY, "w1", "c");
    await l.releaseLeases("ext"); // switched off and on
    expect(pick(10)).toEqual(["b", "d"]);
    ext.prepare(sql.jobEnded[0]).run("w1", "c");
    expect(pick(10)).toEqual(["c"]);
  });

  it("the app cannot queue or reopen what the extension took or finished meanwhile", async () => {
    const { l, ext, pick } = await both();
    const job = { sessionId: "s", jobId: "j", stagedPath: "/s", fingerprint: null, size: 1 };
    expect(pick(2)).toEqual(["a", "b"]);
    ext.prepare(EXT_DONE).run("file_1", null, "job_1", NOW, "w1", "a");
    expect(await l.markQueued("w1", "a", job)).toBe(false);
    expect(await l.markQueued("w1", "b", job)).toBe(false);
    expect(await l.markQueued("w1", "gone", job)).toBe(false);
    await l.setStatus("w1", "a", "pending", { fingerprint: "fp" });
    expect(await l.getAsset("w1", "a")).toMatchObject({ status: "uploaded", remote_file_id: "file_1" });
    expect(await l.markQueued("w1", "c", job)).toBe(true);
    expect(await l.markQueued("w1", "c", job)).toBe(true); // a new link for the same job
  });

  it("any other failure waits, uncharged", async () => {
    const { l, ext, pick } = await both();
    pick(1);
    ext.prepare(EXT_WAIT).run("transport", null, NOW, "w1", "a");
    expect(await l.getAsset("w1", "a")).toMatchObject({ status: "pending", attempts: 0, waiting_reason: "transport", wait_count: 1, first_wait_at: NOW, lease_owner: null });
    expect(await l.countByStatus("w1", NOW)).toMatchObject({ waiting: 1, waitingReason: "transport" });
  });

  it("its notes are kept by key and go with the account", async () => {
    const { l } = await both();
    const k = l.EXT_STATE_KEYS;
    expect(await l.getExtensionProgress(NOW)).toEqual({ lastRunAt: null, jobLimit: null, queued: null, completed24h: 0, stoppedReason: null });
    await l.setExtState(k.stoppedReason, "host_token");
    await l.setExtState(k.stoppedReason, "host_disabled");
    expect((await l.getExtensionProgress(NOW)).stoppedReason).toBe("host_disabled");
    await l.setExtState(k.stoppedReason, null);
    expect(await l.getExtState(k.stoppedReason)).toBeNull();
    await l.setExtState(k.jobLimit, "5");
    await l.clearLedger();
    expect(await l.getExtState(k.jobLimit)).toBeNull();
  });
});
