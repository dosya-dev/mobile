/**
 * The app's chain of background uploads and the photo library's extension on
 * one ledger file at the same time. The chain is the real transport and the
 * real ledger; the extension is a stand-in with a connection of its own that
 * runs the statements of the Swift source, at the moments that hurt: before
 * the planner looks, between its look and its claim, and while it exports.
 * Both send to one server, which notes every arrival and keeps one file per
 * photo, as the real one does (apps/api, direct-arrivals and host/chain tests).
 */
const mockPaths = { root: "" };
/** Runs right after the planner has read its rows, before it takes them. */
const mockAfterListing: { fn: null | (() => void) } = { fn: null };
jest.mock("expo-sqlite", () => ({
  get defaultDatabaseDirectory() { return `${mockPaths.root}/documents`; },
  openDatabaseAsync: jest.fn(async (name: string, _o?: unknown, directory?: string) => {
    const { mkdirSync } = jest.requireActual<typeof import("node:fs")>("node:fs");
    const { DatabaseSync: Db } = jest.requireActual<typeof import("node:sqlite")>("node:sqlite");
    const { memoryDatabase } = jest.requireActual<typeof import("../testing/memorySqlite")>("../testing/memorySqlite");
    const dir = directory ?? `${mockPaths.root}/documents`;
    mkdirSync(dir, { recursive: true });
    const m = memoryDatabase(new Db(`${dir}/${name}`));
    mockOpen.push(m.db);
    return {
      ...m,
      getAllAsync: async (sql: string, ...params: unknown[]) => {
        const rows = await m.getAllAsync(sql, ...params);
        if (/SELECT \* FROM backup_assets[\s\S]*staged_path IS NOT NULL\) DESC/.test(sql)) { const fn = mockAfterListing.fn; mockAfterListing.fn = null; fn?.(); }
        return rows;
      },
      closeAsync: async () => m.db.close(),
    };
  }),
}));
const mockOpen: { close(): void }[] = [];
jest.mock("expo-file-system/legacy", () => {
  const fs = jest.requireActual<typeof import("node:fs")>("node:fs");
  const path = (uri: string) => uri.replace("file://", "");
  return {
    ...jest.requireActual("expo-file-system/legacy"),
    getInfoAsync: async (uri: string) => ({ exists: fs.existsSync(path(uri)) }),
    makeDirectoryAsync: async (uri: string) => { fs.mkdirSync(path(uri), { recursive: true }); },
    deleteAsync: async (uri: string) => { fs.rmSync(path(uri), { force: true }); },
    moveAsync: async ({ from, to }: { from: string; to: string }) => { fs.renameSync(path(from), path(to)); },
  };
});

const mockServer = {
  /** The photo to the file it was stored as. */
  files: new Map<string, string>(),
  /** Every photo whose bytes arrived, as often as they did. */
  arrived: [] as string[],
  receive(id: string, by: "host" | "file"): string {
    this.arrived.push(id);
    if (!this.files.has(id)) this.files.set(id, `${by}_${id}`);
    return this.files.get(id)!;
  },
};

/** The upload session iOS runs for the app. */
const mockNative = {
  jobs: new Map<string, string>(),
  /** The photo behind every session ever handed over. */
  photoOf: new Map<string, string>(),
  finished: [] as { jobId: string; ok: boolean; httpStatus: number }[],
  staged: new Set<string>(),
  sizes: new Map<string, number>(),
  /** Every photo handed to the app's own session, by ledger id. */
  sent: [] as string[],
  onExport: null as null | (() => void),
  async stage(reqs: { localId: string; kind: string }[]) {
    const fn = this.onExport;
    this.onExport = null;
    fn?.();
    const staged: unknown[] = [];
    const failed: unknown[] = [];
    for (const r of reqs) {
      if (r.kind === "pairedVideo") { failed.push({ ...r, reason: "unreadable" }); continue; }
      const path = `/staging/${r.localId}.jpg`;
      this.staged.add(path);
      staged.push({ ...r, path, size: this.sizes.get(r.localId) ?? 1000, filename: `${r.localId}.jpg`, mime: "image/jpeg", elapsedMs: 1 });
    }
    return { staged, failed };
  },
  async enqueue(jobs: { jobId: string; path: string }[]) {
    for (const j of jobs) {
      const id = /([^/]+)\.jpg$/.exec(j.path)![1];
      this.jobs.set(j.jobId, j.path);
      this.photoOf.set(j.jobId, id);
      this.sent.push(id);
    }
  },
  async pending() {
    return [...[...this.jobs.keys()].map((jobId) => ({ jobId, state: "queued" })), ...this.finished.map((f) => ({ jobId: f.jobId, state: "done" }))]
      .map((j) => ({ ...j, bytesSent: 0, bytesTotal: 1 }));
  },
  async drain() { return this.finished.splice(0); },
  async drainKeep() { return [...this.finished]; },
  async ack(ids: string[]) { this.finished = this.finished.filter((f) => !ids.includes(f.jobId)); },
  async cancel() {},
  async stagingUsage() { return { bytes: this.staged.size * 1000, files: this.staged.size, bigFiles: 0, bigBytes: 0 }; },
  async removeStaged(paths: string[]) { for (const p of paths) this.staged.delete(p); },
  async sweepStaging() {},
  addListener() { return { remove() {} }; },
  runUploads() {
    for (const jobId of this.jobs.keys()) this.finished.push({ jobId, ok: true, httpStatus: 200 });
    this.jobs.clear();
  },
};
jest.mock("../../../modules/dosya-background-upload", () => ({
  ...jest.requireActual("../../../modules/dosya-background-upload"),
  appGroupContainerPathSafe: () => `${mockPaths.root}/group`, photosUploadExtensionAvailableSafe: () => true, backgroundUploadNative: () => mockNative, classifyAssetsSafe: async () => null,
}));
let mockSession = 0;
jest.mock("@/api", () => ({
  ...jest.requireActual("@/api"),
  apiRequest: jest.fn(async (path: string, opts: { body: { files?: { client_ref: string }[]; sessions?: { session_id: string }[] } }) => {
    if (path === "/api/upload/init-batch") {
      return { ok: true, refused: [], uploads: opts.body.files!.map((f) => ({
        client_ref: f.client_ref, session_id: `upl_${++mockSession}`, url: "https://storage.test/x", headers: {}, expires_at: Math.floor(Date.now() / 1000) + 86_400,
      })) };
    }
    if (path === "/api/upload/complete-direct") {
      return { ok: true, refused: [], completed: opts.body.sessions!.map((s) => ({ session_id: s.session_id, file_id: mockServer.receive(mockNative.photoOf.get(s.session_id)!, "file"), version: 1, size_bytes: 1 })) };
    }
    throw new Error(`unexpected ${path}`);
  }),
}));
jest.mock("../fingerprint", () => ({ computeFingerprint: async (uri: string) => `fp:${uri}` }));
jest.mock("../api", () => ({ checkFingerprints: async () => ({}), recordFingerprint: async () => {}, resignDirect: async () => ({ uploads: [], refused: [] }) }));
jest.mock("@/lib/keychain", () => ({ getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} }));
jest.mock("../scanner", () => ({ hasPhotoAccess: async () => true }));
jest.mock("../folders", () => ({ resolveBackupFolder: async () => "fld_1", forgetFolderIfGone: async () => {} }));
jest.mock("../cleanup", () => ({ queueDeleteAfterBackup: jest.fn(), flushDeleteAfterBackup: async () => 0, clearDeleteQueue: jest.fn() }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { extensionStatements } from "../testing/extensionSource";
import { queueNextBatch, reconcileQueuedRows, settleFinishedJobs, __resetTransportState } from "./backgroundTransport";
import { __resetLeases } from "../leases";
import { countByStatus, getAsset, getExtensionProgress, isLedgerShared, listPlannable, openLedger, releaseLeases, seedAssets } from "../ledger";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "../settings";
import { useWorkspaceStore } from "@/files/workspaceStore";

const DAY = 86_400_000;
const MAX = 95 * 1024 * 1024;
const sql = extensionStatements();
mockPaths.root = mkdtempSync(join(tmpdir(), "two-engines-"));

/** The other process. */
const extension = {
  db: null as unknown as DatabaseSync,
  held: [] as string[],
  sent: [] as string[],
  job: 0,
  run(statement: string, ...values: (string | number | null)[]) { return this.db.prepare(statement).all(...values) as { local_id: string }[]; },
  /** Takes up to `limit` rows and makes a job for each, as UploadRun.plan on
   * an iOS that does not list the jobs still going. */
  plan(limit: number, now = Date.now()): string[] {
    const got = this.run(sql.lease[0], now + DAY, "w1", now, limit, 5, now - 7 * DAY, MAX).map((r) => r.local_id);
    for (const id of got) this.run(sql.markJob[0], now, "w1", id);
    this.held.push(...got);
    this.sent.push(...got);
    return got;
  },
  finish(): void {
    for (const id of this.held.splice(0)) {
      this.run(sql.markUploaded[0], mockServer.receive(id, "host"), `hfp_${id}`, `job_${++this.job}`, Date.now(), "w1", id);
      this.run(sql.jobEnded[0], "w1", id);
    }
  },
  tooLarge(id: string): void {
    this.held = this.held.filter((h) => h !== id);
    this.sent = this.sent.filter((h) => h !== id);
    for (const q of sql.handBack) this.run(q, "w1", id);
  },
};

beforeAll(async () => {
  await openLedger();
  extension.db = new DatabaseSync(`${mockPaths.root}/group/Library/backup/backup.db`);
  extension.db.exec("PRAGMA busy_timeout = 5000");
});
afterAll(() => {
  extension.db.close();
  for (const d of mockOpen) d.close();
  rmSync(mockPaths.root, { recursive: true, force: true });
});
beforeEach(() => {
  extension.db.exec("DELETE FROM backup_assets; DELETE FROM backup_ext_state");
  Object.assign(extension, { held: [], sent: [] });
  mockServer.files.clear();
  mockServer.arrived = [];
  mockNative.jobs.clear();
  mockNative.photoOf.clear();
  mockNative.finished = [];
  mockNative.staged.clear();
  mockNative.sizes.clear();
  mockNative.sent = [];
  mockNative.onExport = null;
  mockAfterListing.fn = null;
  __resetTransportState();
  __resetLeases();
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, wifiOnly: true }, hydrated: true });
});
const seed = (n: number) => seedAssets("w1", Array.from({ length: n }, (_, i) => ({ local_id: `p${String(i).padStart(3, "0")}`, filename: `p${i}.jpg`, created_at: i + 1 })));
const batch = (maxFiles: number) => queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY, maxFiles });
const twice = (): string[] => { const all = [...mockNative.sent, ...extension.sent]; return all.filter((id, i) => all.indexOf(id) !== i); };

it("both work through one library, and nothing is sent by both", async () => {
  expect(await isLedgerShared()).toBe(true);
  await seed(120);
  for (let round = 0; round < 30; round += 1) {
    if ((await countByStatus("w1")).uploaded === 120) break;
    extension.plan(3);
    mockAfterListing.fn = () => { extension.plan(3); };
    mockNative.onExport = () => { extension.plan(3); };
    await batch(8);
    expect(twice()).toEqual([]);
    mockNative.runUploads();
    if (round % 2 === 0) extension.finish();
    await settleFinishedJobs();
  }
  extension.finish();
  expect(await countByStatus("w1")).toMatchObject({ uploaded: 120, pending: 0, queued: 0, error: 0, leasedByExtension: 0 });
  expect(twice()).toEqual([]);
  // Both really took part.
  expect(mockNative.sent.length).toBeGreaterThan(20);
  expect(extension.sent.length).toBeGreaterThan(20);
  expect((extension.db.prepare("SELECT COUNT(*) AS n FROM backup_assets WHERE lease_owner IS NOT NULL OR attempts > 0").get() as { n: number }).n).toBe(0);
  expect((await getExtensionProgress()).completed24h).toBe(extension.sent.length);
  expect(mockServer.arrived).toHaveLength(120);
  expect(mockServer.files.size).toBe(120);
});

it("a row the extension takes between the planner's look and its claim is left to it", async () => {
  await seed(4);
  mockAfterListing.fn = () => { expect(extension.plan(2)).toHaveLength(2); };
  await batch(4);
  expect(mockNative.sent.sort()).toEqual(["p002", "p003"]);
  expect(extension.sent.sort()).toEqual(["p000", "p001"]);
});

it("while the app exports, the extension gets only what the app did not take", async () => {
  await seed(5);
  mockNative.onExport = () => { expect(extension.plan(10)).toEqual(["p003", "p004"]); };
  await batch(3);
  expect(mockNative.sent.sort()).toEqual(["p000", "p001", "p002"]);
});

it("a row the extension finished stays finished through the app's own passes", async () => {
  await seed(2);
  extension.plan(1);
  await batch(5);
  mockNative.runUploads();
  extension.finish();
  await settleFinishedJobs();
  await reconcileQueuedRows();
  await seed(2); // the library scan finds it again
  expect(await getAsset("w1", "p000")).toMatchObject({ status: "uploaded", remote_file_id: "host_p000", host_file_id: "host_p000", fingerprint: "hfp_p000", lease_owner: null });
  expect(await getAsset("w1", "p001")).toMatchObject({ status: "uploaded", host_file_id: null });
  expect(await batch(5)).toMatchObject({ queued: 0 });
});

it("a file too large for one request goes to the app, and never back to the extension", async () => {
  await seed(2);
  mockNative.sizes.set("p000", 300 * 1024 * 1024); // too much for the upload host only
  mockNative.sizes.set("p001", 5 * 1024 ** 3); // for one request of the app too
  expect(extension.plan(5)).toEqual(["p000", "p001"]);
  expect(await batch(5)).toMatchObject({ queued: 0, large: [] });
  extension.tooLarge("p000");
  extension.tooLarge("p001");
  expect(extension.plan(5)).toEqual([]);
  expect((await batch(5)).large.map((l) => l.localId)).toEqual(["p001"]); // sent in parts by the caller
  expect(mockNative.sent).toEqual(["p000"]);
  // Still the app's while it does.
  expect(await getAsset("w1", "p001")).toMatchObject({ lease_owner: "app", attempts: 0 });
  mockNative.runUploads();
  await settleFinishedJobs();
  expect(await getAsset("w1", "p000")).toMatchObject({ status: "uploaded", error_code: null, ext_job_id: null });
  expect(extension.plan(5)).toEqual([]);
});

it("a row the extension took while the app was suspended over its export is not queued by the app", async () => {
  await seed(2);
  mockNative.onExport = () => {
    extension.db.exec(`UPDATE backup_assets SET lease_until = ${Date.now() - 1} WHERE lease_owner = 'app' AND local_id = 'p000'`);
    expect(extension.plan(5)).toEqual(["p000"]);
  };
  expect(await batch(5)).toMatchObject({ queued: 1 });
  expect(mockNative.sent).toEqual(["p001"]);
  expect([...mockNative.staged]).toEqual(["/staging/p001.jpg"]); // the copy of the other is gone
  mockNative.runUploads();
  extension.finish();
  await settleFinishedJobs();
  expect(await countByStatus("w1")).toMatchObject({ uploaded: 2, pending: 0, queued: 0 });
  expect(mockServer.arrived.sort()).toEqual(["p000", "p001"]);
});

it("a job iOS keeps for days is not made again by the extension; the app may send the file, and it is stored once", async () => {
  await seed(2);
  const plannable = async () => (await listPlannable("w1", 10, 5)).map((r) => r.local_id);
  expect(extension.plan(1, Date.now() - DAY - 1)).toEqual(["p000"]); // its lease is over by now
  expect(await plannable()).toEqual(["p000", "p001"]);
  expect(extension.plan(5)).toEqual(["p001"]);
  // Switched off, and on again: the jobs are still there.
  await releaseLeases("ext");
  expect(extension.plan(5)).toEqual([]);
  expect(twice()).toEqual([]);

  // The app does not wait for iOS for good. Both files go out twice.
  await batch(5);
  expect(twice().sort()).toEqual(["p000", "p001"]);
  extension.finish();
  // The app's own job settles the row.
  expect(await countByStatus("w1")).toMatchObject({ queued: 2, uploaded: 0 });
  mockNative.runUploads();
  await settleFinishedJobs();
  expect(await countByStatus("w1")).toMatchObject({ queued: 0, uploaded: 2 });
  expect(mockServer.arrived.sort()).toEqual(["p000", "p000", "p001", "p001"]);
  expect(await getAsset("w1", "p000")).toMatchObject({ remote_file_id: "host_p000" });
  expect(mockServer.files.size).toBe(2);
});

it("a job not heard of for a week is given up, and the extension may take the row again", async () => {
  await seed(1);
  extension.plan(1, Date.now() - 8 * DAY);
  expect(extension.plan(1)).toEqual(["p000"]);
});
