/**
 * The ledger as the native part of Android's worker uses it. Its statements
 * are kept in testing/workerStatements.json, where the Kotlin tests read them
 * too, and run here on the tables the app creates. The worker's connection
 * binds a SELECT's values as text, as Android's rawQuery does.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import sql from "./testing/workerStatements.json";

const mockState = { dir: "", steps: [] as string[] };
jest.mock("expo-sqlite", () => ({
  get defaultDatabaseDirectory() { return mockState.dir; },
  openDatabaseAsync: jest.fn(async (name: string) => {
    mockState.steps.push("open");
    const { DatabaseSync: Db } = jest.requireActual<typeof import("node:sqlite")>("node:sqlite");
    const { memoryDatabase } = jest.requireActual<typeof import("./testing/memorySqlite")>("./testing/memorySqlite");
    return memoryDatabase(new Db(`${mockState.dir}/${name}`));
  }),
}));
const mockNative: { module: Record<string, unknown> | null } = { module: null };
jest.mock("expo-modules-core", () => {
  const actual = jest.requireActual("expo-modules-core");
  const optional = (name: string): unknown => (name === "DosyaBackupService" ? mockNative.module : null);
  return new Proxy(actual, { get: (t, key) => (key === "requireOptionalNativeModule" ? optional : t[key]) });
});
jest.mock("@/api", () => ({ apiRequest: jest.fn(), ApiError: jest.requireActual("@/api/errors").ApiError }));

import { Platform } from "react-native";

/** Read as text: importing the engine brings the whole app along. */
const engine = readFileSync(join(__dirname, "orchestrator.ts"), "utf8");
const MAX_BACKUP_ATTEMPTS = Number(/MAX_BACKUP_ATTEMPTS = (\d+);/.exec(engine)![1]);
const MAX_SINGLE_SHOT = Number(/MAX_SINGLE_SHOT = (\d+) \* 1024 \* 1024;/.exec(engine)![1]) * 1024 * 1024;

type Ledger = typeof import("./ledger");
type History = typeof import("./history");
/** The app as a new process loads it. */
function boot(): { l: Ledger; h: History } {
  let out!: { l: Ledger; h: History };
  jest.isolateModules(() => {
    Object.defineProperty(jest.requireActual<typeof import("react-native")>("react-native").Platform, "OS", { value: Platform.OS, configurable: true });
    out = { l: jest.requireActual<Ledger>("./ledger"), h: jest.requireActual<History>("./history") };
  });
  return out;
}

// Every test loads the ledger afresh.
jest.setTimeout(30_000);

const NOW = 1_900_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const os = Platform.OS;
let worker: DatabaseSync;
const select = (statement: string, ...args: SQLInputValue[]) => worker.prepare(statement).all(...args.map(String)) as Record<string, unknown>[];
const update = (statement: string, ...args: SQLInputValue[]) => Number(worker.prepare(statement).run(...args).changes);
const pick = (now = NOW) => select(sql.pick, "w1", now, now).map((r) => r.local_id);
const lease = (id: string, now = NOW) => update(sql.lease, now + HOUR, "w1", id, now);

async function seeded(...ids: string[]): Promise<Ledger> {
  const { l, h } = boot();
  await l.openLedger();
  await h.openHistory();
  await l.seedAssets("w1", ids.map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: i + 1 })));
  worker = new DatabaseSync(join(mockState.dir, "backup.db"));
  return l;
}

beforeEach(() => {
  mockState.dir = mkdtempSync(join(tmpdir(), "worker-"));
  mockState.steps.length = 0;
  mockNative.module = null;
});
afterEach(() => {
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  try { worker.close(); } catch { /* not opened, or closed by the test */ }
  rmSync(mockState.dir, { recursive: true, force: true });
});

it("every statement runs on the tables the app creates, with the app's limits", async () => {
  await seeded();
  for (const statement of Object.values(sql)) expect(() => worker.prepare(statement)).not.toThrow();
  expect(select(sql.tables).map((r) => r.name)).toEqual(expect.arrayContaining(["backup_assets", "backup_ext_state", "backup_folder_cache", "backup_runs"]));
  const { l } = boot();
  for (const s of [sql.pick, sql.countForJs, sql.countPlannable]) expect(s).toContain(`attempts < ${MAX_BACKUP_ATTEMPTS} `);
  expect(sql.charge).toContain(`>= ${MAX_BACKUP_ATTEMPTS} `);
  expect(sql.pick).toContain(`size <= ${MAX_SINGLE_SHOT} `);
  expect(sql.countForJs).toContain(`size > ${MAX_SINGLE_SHOT} `);
  expect(sql.waitLimit).toContain(`wait_count > ${l.WAIT_LIMIT} `);
  expect(l.WAIT_LIMIT_AGE_MS).toBe(7 * DAY);
  // Not to be had on the oldest Android the app supports.
  expect(Object.values(sql).join("\n")).not.toMatch(/RETURNING|ON CONFLICT/);
});

it("picks what the app would, around held rows and what only JS can send", async () => {
  const l = await seeded("a", "b", "c", "d", "e", "f#video", "g");
  await l.leaseRows("w1", ["a"], "app", NOW + HOUR, NOW);
  await l.requeueToPending("w1", "b", "busy", { charge: false, reason: "busy", until: NOW + HOUR });
  await l.setStatus("w1", "c", "pending", { size: MAX_SINGLE_SHOT + 1 });
  await l.setMpSession("w1", "d", "{}");
  await l.bumpAttempts("w1", "e", "x");
  expect(pick()).toEqual(["g", "e"]);
  expect(Object.values(select(sql.countForJs, "w1", NOW)[0])).toEqual([3]);
  expect(Object.values(select(sql.countPlannable, "w1", NOW)[0])).toEqual([6]);
  expect(pick(NOW + HOUR)).toEqual(["a", "b", "g", "e"]);
});

it("a row the worker has is left alone by the app, until its lease runs out", async () => {
  const l = await seeded("a", "b");
  const job = { sessionId: "s", jobId: "j", stagedPath: "/s", fingerprint: null, size: 1 };
  expect(update(sql.lease, Date.now() + HOUR, "w1", "a", Date.now())).toBe(1);
  const now = Date.now();
  expect((await l.listPlannable("w1", 9, 5, { now })).map((r) => r.local_id)).toEqual(["b"]);
  expect((await l.listOwed("w1", 9, 5, now)).map((r) => r.local_id)).toEqual(["b"]);
  expect(await l.leaseRows("w1", ["a", "b"], "app", now + HOUR, now)).toEqual(["b"]);
  expect(await l.markQueued("w1", "a", job)).toBe(false);
  expect(await l.countByStatus("w1", now)).toMatchObject({ pending: 2, leasedByWorker: 1, leasedByExtension: 0 });
  expect(await l.countByStatus("w1", now + 2 * HOUR)).toMatchObject({ pending: 2, leasedByWorker: 0 });
  expect((await l.listPlannable("w1", 9, 5, { now: now + 2 * HOUR })).map((r) => r.local_id)).toEqual(["a", "b"]);
  // The other way round, and its own again.
  expect(update(sql.lease, now + HOUR, "w1", "b", now)).toBe(0);
  expect(update(sql.lease, now + HOUR, "w1", "a", now)).toBe(1);
  expect(update(sql.releaseAll)).toBe(1);
  expect(await l.getAsset("w1", "a")).toMatchObject({ status: "pending", attempts: 0, lease_owner: null, lease_until: null });
});

it("a file the worker finished stays finished", async () => {
  const l = await seeded("a");
  expect(update(sql.uploaded, "file_1", "fp", 12, NOW, "w1", "a")).toBe(0); // not without the lease
  lease("a");
  expect(update(sql.uploaded, "file_1", "fp", 12, NOW, "w1", "a")).toBe(1);
  await l.setStatus("w1", "a", "pending", { fingerprint: "other" });
  expect(await l.markQueued("w1", "a", { sessionId: "s", jobId: "j", stagedPath: "/s", fingerprint: null, size: 1 })).toBe(false);
  expect(await l.getAsset("w1", "a")).toMatchObject({ status: "uploaded", remote_file_id: "file_1", fingerprint: "fp", size: 12, uploaded_at: NOW, lease_owner: null, pair_checked: 0 });
  expect((await l.listUploadedUnpaired("w1", 5)).map((r) => r.local_id)).toEqual(["a"]);
});

it("waits and charges end as the app's own do", async () => {
  const l = await seeded("wait", "charge", "app-wait", "app-charge");
  const outcome = async (id: string) => {
    const { status, attempts, waiting_reason, waiting_until, error_code, last_error, wait_count, lease_owner } = (await l.getAsset("w1", id))!;
    return { status, attempts, waiting_reason, waiting_until, error_code, last_error, wait_count, lease_owner };
  };
  lease("wait");
  update(sql.wait, "busy", NOW + HOUR, "busy", "Busy", NOW, null, "w1", "wait");
  await l.requeueToPending("w1", "app-wait", "Busy", { charge: false, reason: "busy", until: NOW + HOUR, code: "busy" });
  expect(await outcome("wait")).toEqual(await outcome("app-wait"));
  lease("charge");
  update(sql.charge, "HTTP 400", "http_400", "w1", "charge");
  await l.requeueToPending("w1", "app-charge", "HTTP 400", { code: "http_400" });
  expect(await outcome("charge")).toEqual(await outcome("app-charge"));

  for (let i = 0; i < 4; i += 1) { lease("charge"); update(sql.charge, "HTTP 400", "http_400", "w1", "charge"); }
  expect(await outcome("charge")).toMatchObject({ status: "error", attempts: 5, error_code: "http_400" });
});

it("an upload that was opened is known to the next run, until it is finished or gone", async () => {
  const l = await seeded("a");
  const open = () => { lease("a"); return update(sql.setSession, "s1", "fp", "image/jpeg", 2_000_000_000, "w1", "a"); };
  const picked = () => select(sql.pick, "w1", NOW, NOW).map((r) => [r.session_id, r.fingerprint, r.content_type]);
  expect(update(sql.setSession, "s1", "fp", "image/jpeg", 1, "w1", "a")).toBe(0); // not without the lease
  expect(open()).toBe(1);
  update(sql.releaseAll);
  expect(picked()).toEqual([["s1", "fp", "image/jpeg"]]);
  // The file is stored but not registered yet: ask again, do not send again.
  lease("a");
  update(sql.wait, "busy", null, "busy", "Busy", NOW, "s1", "w1", "a");
  expect((await l.getAsset("w1", "a"))!.session_id).toBe("s1");
  lease("a");
  expect(update(sql.clearSession, "w1", "a")).toBe(1);
  expect(picked()).toEqual([[null, "fp", "image/jpeg"]]);
  for (const end of [
    () => update(sql.charge, "HTTP 400", "http_400", "w1", "a"),
    () => update(sql.wait, "reopen", null, "not_found", "x", NOW, null, "w1", "a"),
    () => update(sql.uploaded, "file_1", "fp", 12, NOW, "w1", "a"),
  ]) {
    open();
    expect(end()).toBe(1);
    expect((await l.getAsset("w1", "a"))!.session_id).toBeNull();
  }
});

it("a row the app left as failed is opened again with the tries it had", async () => {
  const l = await seeded("tries", "spent", "waited", "pending");
  for (const [id, attempts, waits] of [["tries", 2, 0], ["spent", 5, 0], ["waited", 0, 51]] as const) {
    await l.setStatus("w1", id, "error", { lastError: "x", errorCode: "unreadable" });
    worker.exec(`UPDATE backup_assets SET attempts = ${attempts}, wait_count = ${waits} WHERE local_id = '${id}'`);
  }
  expect(select(sql.failed, "w1").map((r) => r.local_id)).toEqual(["tries"]);
  expect(sql.failed).toContain(`attempts < ${MAX_BACKUP_ATTEMPTS} AND wait_count <= ${l.WAIT_LIMIT} `);
  expect(["tries", "spent", "pending"].map((id) => update(sql.reopen, "w1", id))).toEqual([1, 0, 0]);
  expect(await l.getAsset("w1", "tries")).toMatchObject({ status: "pending", attempts: 2, error_code: "unreadable" });
  expect(pick()).toContain("tries");
});

it("a photo without a video in it is marked, so that JS never asks", async () => {
  const l = await seeded("plain", "motion");
  expect(update(sql.pairChecked, "w1", "plain")).toBe(0); // not without the lease
  for (const id of ["plain", "motion"]) lease(id);
  expect(update(sql.pairChecked, "w1", "plain")).toBe(1);
  for (const id of ["plain", "motion"]) update(sql.uploaded, "f", "fp", 1, NOW, "w1", id);
  expect((await l.listUploadedUnpaired("w1", 5, { stillsOnly: true })).map((r) => r.local_id)).toEqual(["motion"]);
});

it("an upload it was stopped in the middle of is there for the app to ask about", async () => {
  const l = await seeded("a", "b", "never");
  for (const id of ["a", "b"]) { lease(id, Date.now()); update(sql.setSession, `s_${id}`, "fp", "image/jpeg", 2_000_000_000, "w1", id); }
  expect(await l.listStartedUploads("w1", 9)).toEqual([]); // still the worker's
  update(sql.releaseAll);
  expect((await l.listStartedUploads("w1", 9)).map((r) => [r.local_id, r.session_id])).toEqual([["a", "s_a"], ["b", "s_b"]]);
  await l.forgetStartedUpload("w1", "a", "another");
  await l.forgetStartedUpload("w1", "a", "s_a");
  await l.holdStartedUpload("w1", "b", "s_b", "busy", Date.now() + HOUR);
  expect(await l.listStartedUploads("w1", 9)).toEqual([]);
  expect(await l.getAsset("w1", "a")).toMatchObject({ status: "pending", session_id: null, attempts: 0 });
  expect(await l.getAsset("w1", "b")).toMatchObject({ status: "pending", session_id: "s_b", waiting_reason: "busy", attempts: 0 });
  expect(await l.listOwedIds("w1", MAX_BACKUP_ATTEMPTS)).toEqual((await l.listOwed("w1", 9, MAX_BACKUP_ATTEMPTS)).map((r) => r.local_id));
  expect(await l.listOwedIds("w1", MAX_BACKUP_ATTEMPTS)).toEqual(["a", "never"]);
});

it("a file over the user's limit is left out with the words the app uses", async () => {
  const l = await seeded("a", "app");
  const text = "Larger than your 5 byte limit";
  lease("a");
  expect(update(sql.skippedLarge, 9, text, "w1", "a")).toBe(1);
  await l.setStatus("w1", "app", "skipped_large", { lastError: text, size: 9 });
  const { local_id: _a, filename: _f, created_at: _c, ...native } = (await l.getAsset("w1", "a"))!;
  expect(await l.getAsset("w1", "app")).toMatchObject(native);
});

it("too many waits over a week end in a failure the user sees", async () => {
  const l = await seeded("a");
  const wait = (at: number) => {
    lease("a", at);
    update(sql.wait, "transport", null, "transport", "x", at, null, "w1", "a");
    return update(sql.waitLimit, "gave up", "w1", "a", at - l.WAIT_LIMIT_AGE_MS);
  };
  for (let i = 0; i < 51; i += 1) expect(wait(NOW)).toBe(0);
  expect(wait(NOW + 7 * DAY)).toBe(1);
  expect(await l.getAsset("w1", "a")).toMatchObject({ status: "error", attempts: 0, last_error: "gave up", error_code: "transport", waiting_reason: null });
});

it("a new photo is added once, and never over a row that is there", async () => {
  const l = await seeded("1");
  const add = (id: string) => update(sql.discover, "w1", id, "IMG.jpg", 5, 100, "image/jpeg");
  expect([add("1"), add("2"), add("2")]).toEqual([0, 1, 0]);
  expect(await l.getAsset("w1", "2")).toMatchObject({ status: "pending", size: 5, created_at: 100, attempts: 0, pair_checked: 0 });
  // A photo dated in the future does not decide where the search begins.
  update(sql.discover, "w1", "3", "IMG.jpg", 5, 9_999_999_999, "image/jpeg");
  expect(Object.values(select(sql.newestCreatedAt, "w1", 1000)[0])).toEqual([100]);
});

it("the notes and the folder ids are the same on both sides, and go with the account", async () => {
  const l = await seeded("a");
  const k = l.WORKER_STATE_KEYS;
  expect(await l.isJsWindowRequested()).toBe(false);
  update(sql.stateSet, k.jsRequested, "1");
  expect(await l.isJsWindowRequested()).toBe(true);
  await l.clearJsWindowRequest();
  expect(select(sql.stateGet, k.jsRequested)).toEqual([]);
  expect(await l.getLastJsWindowAt()).toBeNull();
  await l.markJsWindow(NOW);
  expect(await l.getLastJsWindowAt()).toBe(NOW);
  expect(select(sql.stateGet, "android_js_last_window_at")).toEqual([{ value: String(NOW) }]);
  expect(l.nativeWatermarkKey("w1")).toBe("android_native_watermark_ms_w1");
  expect(l.nativeAddedKey("w1")).toBe("android_native_added_ms_w1");
  expect(l.nativeUnavailableKey("w1")).toBe("android_native_unavailable_until_w1");

  const path = "Mobile Backup/Pixel/Camera Roll/2026/12";
  await l.putCachedFolder("w1", path, "fld_1", NOW);
  expect(select(sql.folderGet, "w1", path, NOW - l.FOLDER_CACHE_MAX_AGE_MS)).toEqual([{ folder_id: "fld_1" }]);
  expect(await l.getCachedFolder("w1", path, NOW + l.FOLDER_CACHE_MAX_AGE_MS)).toBeNull();
  update(sql.folderPut, "w1", path, "fld_2", NOW + 1);
  expect(await l.getCachedFolder("w1", path, NOW + 1)).toBe("fld_2");
  expect(await l.getCachedFolder("w2", path, NOW + 1)).toBeNull();
  await l.putCachedFolder("w1", path, null);
  expect(await l.getCachedFolder("w1", path, NOW + 1)).toBeNull();

  await l.putCachedFolder("w1", path, "fld_3", NOW);
  await l.clearLedger();
  expect(await l.getCachedFolder("w1", path, NOW)).toBeNull();
  expect(await l.getLastJsWindowAt()).toBeNull();
});

it("a run without JS is in the history beside the others", async () => {
  await seeded("a");
  const { h } = boot();
  await h.recordBackupRun({ workspace_name: "W", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 1 });
  await h.recordBackupRun({ workspace_name: "W", uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: 2, window_kind: "worker" });
  update(sql.recordRun, "run_native_3", "W", 4, 2, 0, 1, 3, 60_000, 4, 7, 0, "ran");
  expect((await h.getBackupHistory())[0]).toEqual({
    id: "run_native_3", workspace_name: "W", uploaded: 4, deduped: 2, skipped_large: 0, failed: 1, at: 3,
    platform: "android", window_kind: h.NATIVE_WORKER_WINDOW_KIND, window_ms: 60_000, settled: 4, planned: 7, queued: 0, staging_ms: null, outcome: "ran",
  });
  expect(await h.listWindowKinds()).toEqual(["worker", "worker-native"]);
  // What the next window tells for the runs before it.
  update(sql.recordRun, "run_native_4", "W", 1, 0, 0, 0, 4, 5_000, 1, 1, 0, "ran");
  expect(await h.nativeRunsSinceWindow()).toEqual({ uploaded: 5, deduped: 2, failed: 1, ms: 65_000 });
  await h.recordBackupRun({ workspace_name: "W", uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: 4, window_kind: "worker" });
  expect(await h.nativeRunsSinceWindow()).toBeNull();
});

describe("one side at a time", () => {
  it("the app opens the file only once the worker has let go, and drops what a killed run held", async () => {
    await seeded("a");
    lease("a", Date.now());
    worker.close();
    mockState.steps.length = 0;
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    let letGo!: () => void;
    mockNative.module = { ledgerHandoff: () => { mockState.steps.push("handoff"); return new Promise<void>((r) => { letGo = () => { mockState.steps.push("closed"); r(); }; }); } };
    const { l } = boot();
    const opening = l.openLedger();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockState.steps).toEqual(["handoff"]);
    letGo();
    await opening;
    expect(mockState.steps).toEqual(["handoff", "closed", "open"]);
    expect(await l.getAsset("w1", "a")).toMatchObject({ status: "pending", lease_owner: null });
    expect(l.androidLedgerPath()).toBe(join(mockState.dir, "backup.db"));
  });

  it("opens on a new install, on an older binary, and when the handoff fails", async () => {
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    for (const native of [{ ledgerHandoff: async () => {} }, { scheduleWorker: () => {} }, { ledgerHandoff: () => { throw new Error("x"); } }, null]) {
      mockNative.module = native;
      const { l } = boot();
      await expect(l.openLedger()).resolves.toBeUndefined();
      await expect(l.countByStatus("w1")).resolves.toMatchObject({ pending: 0, leasedByWorker: 0 });
    }
  });

  it("names no path on iOS", () => {
    expect(boot().l.androidLedgerPath()).toBeNull();
  });
});
