/**
 * Twenty relaunch windows in a row, the way iOS hands them out: a few
 * seconds each, a burst of job events in every one, the system uploading the
 * queued jobs in between. The wake-up path (background.ts), the transport and
 * the ledger (over SQLite) are the real ones; the native session and the
 * server are stand-ins that honour the link expiry and the refusal codes.
 * The run in the middle is the real orchestrator too; only the library scan
 * under it finds nothing new, and the policy reading is set by the test.
 *
 * What has to hold for the chain to live through a night: every window that
 * finds something local to send queues something, no `wait` outcome ever
 * costs a row an attempt, and after every window iOS still holds a job (so
 * there will be another window).
 */
const mockDb = { current: null as null | import("../testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));
// The ledger is where the photo library's extension can reach it, so every
// window here takes and lets go of its rows.
jest.mock("expo-file-system/legacy", () => ({ ...jest.requireActual("expo-file-system/legacy"), getInfoAsync: jest.fn(async () => ({ exists: true })) }));

const mockServer = {
  nextSession: 1,
  /** Presigned links live this long (the server's TTL after Phase 0). */
  ttlS: 7 * 24 * 3600 - 3600,
  sessions: new Map<string, { ref: string; expiresAt: number; uploaded: boolean; done: boolean }>(),
  /** Answer the next complete-direct with `busy` for every session, once. */
  busyOnce: false,
  /** Refuse part of the next init-batch with the "not now" codes, once. */
  refuseOnce: false,
  refusedCount: 0,
  /** What the next init-batch answers instead of uploads: a pause, or nothing at all. */
  initFails: null as null | "paused" | "outage",
  resigned: 0,
  initCalls: 0,
  completeCalls: 0,
  reset() { this.nextSession = 1; this.sessions.clear(); this.busyOnce = false; this.refuseOnce = false; this.refusedCount = 0; this.initFails = null; this.resigned = 0; this.initCalls = 0; this.completeCalls = 0; },
};
jest.mock("@/api", () => {
  class ApiError extends Error {
    status: number; code?: string; retryAfterS?: number;
    constructor(message: string, status: number, code?: string, retryAfterS?: number) { super(message); this.name = "ApiError"; this.status = status; this.code = code; this.retryAfterS = retryAfterS; }
  }
  const apiRequest = jest.fn(async (path: string, opts: { body?: unknown }) => {
    const now = Math.floor(Date.now() / 1000);
    if (path === "/api/upload/init-batch") {
      mockServer.initCalls += 1;
      const fails = mockServer.initFails;
      mockServer.initFails = null;
      if (fails === "paused") throw new ApiError("Writes are paused", 503, "writes_paused", 60);
      if (fails === "outage") throw new TypeError("Network request failed");
      const files = (opts.body as { files: { client_ref: string; mime_type: string }[] }).files;
      const codes = ["not_started", "race", "busy"];
      const refused = mockServer.refuseOnce
        ? files.slice(0, 3).map((f, i) => ({ client_ref: f.client_ref, code: codes[i], error: "not now", ...(codes[i] === "busy" ? { retry_after_s: 5 } : {}) }))
        : [];
      mockServer.refuseOnce = false;
      mockServer.refusedCount += refused.length;
      const uploads = files.slice(refused.length).map((f) => {
        const id = `upl_${mockServer.nextSession++}`;
        const expiresAt = now + mockServer.ttlS;
        mockServer.sessions.set(id, { ref: f.client_ref, expiresAt, uploaded: false, done: false });
        return { client_ref: f.client_ref, session_id: id, url: `https://storage.test/${id}?exp=${expiresAt}`, headers: { "Content-Type": f.mime_type }, expires_at: expiresAt };
      });
      return { ok: true, uploads, refused };
    }
    if (path === "/api/upload/complete-direct") {
      mockServer.completeCalls += 1;
      const entries = (opts.body as { sessions: { session_id: string }[] }).sessions;
      const completed: unknown[] = [];
      const refused: unknown[] = [];
      for (const e of entries) {
        const s = mockServer.sessions.get(e.session_id);
        if (!s) { refused.push({ session_id: e.session_id, code: "not_found", error: "Upload session not found" }); continue; }
        if (mockServer.busyOnce) { refused.push({ session_id: e.session_id, code: "busy", error: "Could not register the upload", retry_after_s: 5 }); continue; }
        if (!s.uploaded) { refused.push({ session_id: e.session_id, code: "not_uploaded", error: "No object has been uploaded for this session" }); continue; }
        s.done = true;
        completed.push({ session_id: e.session_id, file_id: `file_${e.session_id}`, version: 1, size_bytes: 10 });
      }
      mockServer.busyOnce = false;
      return { ok: true, completed, refused };
    }
    throw new ApiError(`unexpected ${path}`, 500);
  });
  return { apiRequest, ApiError };
});

/** The native session: a staging directory, a job table and the uploads iOS runs between windows. */
const mockNative = {
  msPerFile: 800,
  assets: new Map<string, { local: boolean }>(),
  staged: new Set<string>(),
  jobs: new Map<string, { url: string; path: string }>(),
  finished: [] as { jobId: string; ok: boolean; httpStatus?: number; error?: string }[],
  reads: 0,
  stageCalls: 0,
  /** Runs before each export, with the asset and whether it may be downloaded. */
  onExport: null as null | ((localId: string, allowNetwork: boolean) => void),
  /** Uploads that answered 403 because their link had run out. */
  expiredPuts: 0,
  windowOpenedAt: 0,
  chargeDone: 0,
  chargeAsked: 0,
  /** Whether this binary can say which originals are on the phone. */
  classifies: false,
  scheduleChargeWindow: async () => true,
  onJobFinished: null as null | (() => void),
  reset() { this.onExport = null; this.chargeDone = 0; this.chargeAsked = 0; this.classifies = false; this.expiredPuts = 0; this.windowOpenedAt = 0; this.assets.clear(); this.staged.clear(); this.jobs.clear(); this.finished = []; this.reads = 0; this.stageCalls = 0; },
  async stage(reqs: { localId: string; kind: string }[], options?: { deadlineMs?: number; allowNetwork?: boolean }) {
    this.stageCalls += 1;
    const staged: unknown[] = [];
    const failed: unknown[] = [];
    for (const r of reqs) {
      if (r.kind === "pairedVideo") { failed.push({ localId: r.localId, kind: r.kind, reason: "unreadable" }); continue; }
      this.onExport?.(r.localId, options?.allowNetwork !== false);
      const a = this.assets.get(r.localId);
      if (!a) { failed.push({ localId: r.localId, kind: r.kind, reason: "unreadable" }); continue; }
      if (!a.local && options?.allowNetwork === false) { failed.push({ localId: r.localId, kind: r.kind, reason: "network_required" }); continue; }
      if (options?.deadlineMs !== undefined && Date.now() + this.msPerFile > options.deadlineMs) { failed.push({ localId: r.localId, kind: r.kind, reason: "deadline" }); continue; }
      mockClock.advance(this.msPerFile);
      const path = `/staging/${r.localId}.jpg`;
      this.staged.add(path);
      staged.push({ localId: r.localId, kind: r.kind, path, size: 1000, filename: `${r.localId}.jpg`, mime: "image/jpeg", elapsedMs: this.msPerFile });
    }
    return { staged, failed };
  },
  async enqueue(jobs: { jobId: string; url: string; path: string }[]) { for (const j of jobs) this.jobs.set(j.jobId, { url: j.url, path: j.path }); },
  async pending() {
    return [
      ...[...this.jobs.keys()].map((jobId) => ({ jobId, state: "queued", bytesSent: 0, bytesTotal: 1000 })),
      ...this.finished.map((f) => ({ jobId: f.jobId, state: f.ok ? "done" : "failed", bytesSent: 1000, bytesTotal: 1000 })),
    ];
  },
  async drain() { const out = this.finished; this.finished = []; return out; },
  async drainKeep() { this.reads += 1; return [...this.finished]; },
  async ack(ids: string[]) { this.finished = this.finished.filter((f) => !ids.includes(f.jobId)); },
  async cancel(ids: string[]) { for (const id of ids) this.jobs.delete(id); },
  async stagingUsage() { return { bytes: this.staged.size * 1000, files: this.staged.size, bigFiles: 0, bigBytes: 0 }; },
  async removeStaged(paths: string[]) { for (const p of paths) this.staged.delete(p); },
  async sweepStaging(keep: string[]) { for (const p of [...this.staged]) if (!keep.includes(p)) this.staged.delete(p); },
  addListener(_event: string, fn: () => void) { this.onJobFinished = fn; return { remove() {} }; },
  async relaunchWindowOpenedAt() { return this.windowOpenedAt; },
  async relaunchWindowRemainingMs() { return this.windowOpenedAt ? Math.max(0, this.windowOpenedAt + 25_000 - Date.now()) : -1; },
  async finishRelaunch() { this.windowOpenedAt = 0; },
  /** iOS runs the queued jobs while the app is suspended; the link decides the answer. */
  runUploads() {
    for (const [jobId, j] of [...this.jobs.entries()]) {
      const exp = Number(new URL(j.url).searchParams.get("exp"));
      if (exp * 1000 <= Date.now()) {
        this.expiredPuts += 1;
        this.finished.push({ jobId, ok: false, httpStatus: 403, error: "HTTP 403: AccessDenied" });
      }
      else {
        const s = mockServer.sessions.get(jobId);
        if (s) s.uploaded = true;
        this.finished.push({ jobId, ok: true, httpStatus: 200 });
      }
      this.jobs.delete(jobId);
    }
  },
};
jest.mock("../../../modules/dosya-background-upload", () => {
  const actual = jest.requireActual("../../../modules/dosya-background-upload");
  return {
    ...actual,
    appGroupContainerPathSafe: () => "/group",
    photosUploadExtensionAvailableSafe: () => true,
    photosUploadExtensionStateSafe: async () => ({ enabled: true, lastRunAt: null, jobLimit: null, queued: null, completed24h: null }),
    backgroundUploadNative: () => mockNative,
    onChargeWindow: (fn: (e: unknown) => void) => { (mockWindowOn ??= {}).open = fn; return () => {}; },
    onChargeWindowExpiring: (fn: (e: unknown) => void) => { (mockWindowOn ??= {}).expiring = fn; return () => {}; },
    chargeWindowDoneSafe: () => { mockNative.chargeDone += 1; },
    scheduleChargeWindowSafe: async () => { mockNative.chargeAsked += 1; return true; },
    scheduleRefreshSafe: async () => true,
    classifyAssetsSafe: async (ids: string[]) => (mockNative.classifies
      ? ids.filter((id) => mockNative.assets.has(id)).map((localId) => ({ localId, local: mockNative.assets.get(localId)!.local }))
      : null),
  };
});
// No initializer: background.ts subscribes while the imports below run.
// eslint-disable-next-line no-var
var mockWindowOn: Record<string, (e: unknown) => void>;
const mockClock = { t: 1_700_000_000_000, now() { return this.t; }, advance(ms: number) { this.t += ms; } };

jest.mock("../fingerprint", () => ({ computeFingerprint: jest.fn(async (uri: string) => `fp:${uri}`) }));
jest.mock("../api", () => ({ checkFingerprints: jest.fn(async () => ({})), recordFingerprint: jest.fn(async () => {}),
  // A new link for the same session, with a new life.
  resignDirect: jest.fn(async (ids: string[]) => {
    const expiresAt = Math.floor(Date.now() / 1000) + mockServer.ttlS;
    const uploads = ids.filter((id) => mockServer.sessions.has(id)).map((id) => {
      mockServer.resigned += 1;
      return { session_id: id, url: `https://storage.test/${id}?exp=${expiresAt}`, headers: {}, expires_at: expiresAt };
    });
    return { uploads, refused: ids.filter((id) => !mockServer.sessions.has(id)).map((id) => ({ session_id: id, code: "not_found", error: "gone" })) };
  }),
}));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
jest.mock("../folders", () => ({ resolveBackupFolder: jest.fn(async () => "fld_1"), forgetFolderIfGone: async () => {} }));
jest.mock("../livePhoto", () => ({
  livePhotoLedgerId: (id: string) => `${id}#video`,
  isLivePhotoLedgerId: (id: string) => id.endsWith("#video"),
  resolvePairedVideo: jest.fn(async () => null),
}));
jest.mock("../cleanup", () => ({ queueDeleteAfterBackup: jest.fn(), flushDeleteAfterBackup: jest.fn(async () => 0), clearDeleteQueue: jest.fn() }));
// Nothing new in the library: every row is in the ledger already.
jest.mock("../scanner", () => ({
  hasPhotoAccess: jest.fn(async () => true),
  scanAssets: jest.fn(async (onBatch: (a: unknown[]) => Promise<void>) => { await onBatch([]); return true; }),
  resolveAsset: jest.fn(async () => ({ asset: null, reason: "unreadable" })),
}));
jest.mock("../albumDefaults", () => ({ ensureAlbumDefaults: jest.fn(async () => {}) }));
jest.mock("../foregroundService", () => ({
  startBackupService: jest.fn(), startBackupServiceSoon: jest.fn(), updateBackupService: jest.fn(), stopBackupService: jest.fn(), flushPendingBackupService: jest.fn(),
}));
jest.mock("@/upload/resumable", () => ({ uploadResumable: jest.fn(async () => "file_big") }));
jest.mock("@/files/posterOnUpload", () => ({ startPosterOnUpload: jest.fn() }));
jest.mock("@/upload/controller", () => ({
  isFatalUploadError: (m: string) => /storage limit/i.test(m), startUploads: jest.fn(), drainPump: jest.fn(async () => {}),
  setBackupPumpDeadline: jest.fn(), isBackupPumpPastDeadline: () => false, closeBackupPumpWindow: jest.fn(), setBackupForegroundSession: jest.fn(),
}));

// What the wake-up path touches besides the transport.
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn(async () => false) }));
jest.mock("expo-background-task", () => ({ registerTaskAsync: jest.fn(), unregisterTaskAsync: jest.fn(), BackgroundTaskResult: { Success: 1, Failed: 2 } }));
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => ({ remove: jest.fn() })), MediaType: { photo: "photo", video: "video" } }));
jest.mock("expo-battery", () => ({ BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 }, getBatteryStateAsync: jest.fn(async () => 1) }));
jest.mock("@/auth/authStore", () => ({
  getAccessToken: () => "dosm_tok",
  useAuthStore: { getState: () => ({ hydrateForBackground: async () => mockPhone.session }) },
}));
jest.mock("../policy", () => ({
  ...jest.requireActual("../policy"),
  readPolicyInputs: jest.fn(async () => ({ connected: true, onWifi: mockPhone.onWifi, charging: true, batteryPercent: 90 })),
}));
/** The real runs, counted. */
jest.mock("../orchestrator", () => {
  const actual = jest.requireActual<typeof import("../orchestrator")>("../orchestrator");
  return {
    ...actual,
    runBackup: async (...args: Parameters<typeof actual.runBackup>) => {
      mockRuns.push({ settled: args[2]?.settled === true });
      const out = await actual.runBackup(...args);
      mockQueued.n += out.enqueued;
      return out;
    },
  };
});
/** What the wake finds: the keychain and the network. */
const mockPhone = { session: "ready" as "ready" | "locked", onWifi: true };
const mockRuns: { settled: boolean }[] = [];
const mockQueued = { n: 0 };

import { AppState, Platform } from "react-native";
import { DatabaseSync } from "node:sqlite";
import { memoryDatabase } from "../testing/memorySqlite";
import { queueNextBatch, __resetTransportState } from "./backgroundTransport";
import { __setChainRetirementSwitch } from "../chainRetirement";
import { startBackgroundUploadEvents, __setChargePauses, __settleIdle } from "../background";
import { whenRunIdle } from "../orchestrator";
import { EXT_STATE_KEYS, openLedger, seedAssets, setExtState, listPlannable, countByStatus } from "../ledger";
import { getBackupHistory } from "../history";
import { lastBackgroundRun } from "../ui/backgroundRun";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadBlock } from "@/upload/uploadBlock";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "../settings";

const WINDOW_MS = 25_000;
/** What is left of it for exports: no export starts that would overrun this. */
const STAGING_MS = WINDOW_MS - 8_000;
/** Finished jobs arrive one event each; iOS delivers them in a burst. */
const EVENTS_PER_WINDOW = 5;
const WINDOWS = 20;
const LOCAL = 600;
const IN_CLOUD = 20;
const MAX_ATTEMPTS = 5;

const db = new DatabaseSync(":memory:");
mockDb.current = memoryDatabase(db);
let clockSpy: jest.SpyInstance;

beforeAll(() => {
  clockSpy = jest.spyOn(Date, "now").mockImplementation(() => mockClock.now());
  startBackgroundUploadEvents();
});
afterAll(() => clockSpy.mockRestore());

beforeEach(async () => {
  __resetTransportState();
  mockServer.reset();
  mockNative.reset();
  mockRuns.length = 0;
  mockPhone.session = "ready";
  mockPhone.onWifi = true;
  mockQueued.n = 0;
  mockClock.t = 1_700_000_000_000;
  db.exec("DROP TABLE IF EXISTS backup_assets; DROP TABLE IF EXISTS backup_runs");
  await openLedger();
  useUploadBlock.setState({ reason: null });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, wifiOnly: true }, hydrated: true });
  const assets: { local_id: string; filename: string; created_at: number }[] = [];
  for (let i = 0; i < LOCAL; i += 1) { mockNative.assets.set(`L${i}`, { local: true }); assets.push({ local_id: `L${i}`, filename: `L${i}.jpg`, created_at: i }); }
  // Spread through the library's dates, so every window meets a few.
  for (let i = 0; i < IN_CLOUD; i += 1) { mockNative.assets.set(`C${i}`, { local: false }); assets.push({ local_id: `C${i}`, filename: `C${i}.jpg`, created_at: i * 10 + 5 }); }
  await seedAssets("w1", assets);
});

const maxAttempts = (): number => (db.prepare("SELECT COALESCE(MAX(attempts), 0) AS m FROM backup_assets").get() as { m: number }).m;
/** Photos whose bytes the server has under more than one session: it finishes
 * every one of them by itself, so each would be a second file. */
const storedTwice = (): string[] => {
  const refs = [...mockServer.sessions.values()].filter((s) => s.uploaded).map((s) => s.ref);
  return refs.filter((r, i) => refs.indexOf(r) !== i);
};
const errorRows = (): number => (db.prepare("SELECT COUNT(*) AS n FROM backup_assets WHERE status = 'error'").get() as { n: number }).n;

/** One relaunch window: iOS opens it and reports a burst of finished jobs. */
async function window(expected: { settles?: number } = {}): Promise<{ queued: number; localPendingBefore: number }> {
  const opened = Date.now();
  const localPendingBefore = (await listPlannable("w1", 10_000, MAX_ATTEMPTS, { excludeNeedsDownload: true })).filter((r) => mockNative.assets.get(r.local_id)?.local).length;
  const readsBefore = mockNative.reads;
  const initBefore = mockServer.initCalls;
  const queuedBefore = mockQueued.n;
  const runsBefore = mockRuns.length;
  const wakesBefore = (await getBackupHistory()).filter((r) => r.window_kind != null).length;
  mockNative.windowOpenedAt = opened;
  for (let i = 0; i < EVENTS_PER_WINDOW; i += 1) mockNative.onJobFinished?.();
  await __settleIdle();
  // The last holder lets go of the window a few ticks after its pass ends.
  for (let i = 0; i < 20 && mockNative.windowOpenedAt; i += 1) await new Promise((r) => setImmediate(r));
  expect(mockNative.windowOpenedAt).toBe(0); // handed back to iOS, not held to the cap
  expect(mockNative.reads - readsBefore).toBe(expected.settles ?? 1); // exactly one settle for five events
  // One run spends the window. The last event may run again, once, because the
  // native queue is under half full; the events before it reach no server. A
  // run asks for one batch sized to the window and for what fits behind it
  // where originals in iCloud cost no time, never one batch per event.
  expect(mockRuns.length - runsBefore).toBeLessThanOrEqual(2);
  expect(mockServer.initCalls - initBefore).toBeLessThan(EVENTS_PER_WINDOW);
  expect(mockQueued.n - queuedBefore).toBeLessThanOrEqual(Math.floor(STAGING_MS / mockNative.msPerFile));
  expect(mockRuns.slice(runsBefore).every((r) => r.settled)).toBe(true); // no run settles a second time
  // One history row for the window, whatever the number of events, and it
  // carries what the whole window did.
  const wakes = (await getBackupHistory()).filter((r) => r.window_kind != null);
  expect(wakes.length - wakesBefore).toBe(1);
  expect(wakes[0]).toMatchObject({ window_kind: "relaunch", window_ms: WINDOW_MS, queued: mockQueued.n - queuedBefore });
  if (mockQueued.n > queuedBefore) expect(wakes[0].planned).toBeGreaterThanOrEqual(mockQueued.n - queuedBefore);
  expect(Date.now()).toBeLessThanOrEqual(opened + WINDOW_MS); // nothing ran past the window
  return { queued: mockQueued.n - queuedBefore, localPendingBefore };
}

/** The phone between windows: iOS uploads what is queued, then wakes the app again. */
function betweenWindows(gapMs = 5 * 60_000): void {
  mockClock.advance(gapMs);
  mockNative.runUploads();
}

/** A charge window: minutes, the network allowed, and iOS uploading in it. */
async function chargeWindow(rounds: number): Promise<void> {
  const doneBefore = mockNative.chargeDone;
  const opened = Date.now();
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 30; i += 1) { await __settleIdle(); await whenRunIdle(); await new Promise((r) => setImmediate(r)); }
  };
  mockWindowOn.open({ kind: "charge", openedAt: opened, deadlineMs: opened + 25 * 60_000 });
  await settled();
  for (let i = 0; i < rounds; i += 1) {
    mockClock.advance(60_000);
    mockNative.runUploads();
    mockNative.onJobFinished?.();
    await settled();
  }
  expect(mockNative.chargeDone).toBe(doneBefore); // still being used
  // The charger was pulled: iOS wants the window back.
  mockWindowOn.expiring({ kind: "charge" });
  for (let i = 0; i < 200 && mockNative.chargeDone === doneBefore; i += 1) await new Promise((r) => setTimeout(r, 5));
  await settled();
  expect(mockNative.chargeDone).toBe(doneBefore + 1);
}

describe("beside the photo library's extension", () => {
  const ext = (where: string): void => { db.exec(`UPDATE backup_assets SET ${where}`); };
  const rows = (where: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM backup_assets WHERE ${where}`).get() as { n: number }).n;

  it("never touches a row the extension holds, counts what it finished, and takes back what it let go", async () => {
    const day = Date.now() + 24 * 60 * 60_000;
    // The oldest rows, which the chain would take first.
    ext(`lease_owner = 'ext', lease_until = ${day} WHERE local_id IN ('L0','L1','L2','L3','L4','L5')`);
    const exported = new Set<string>();
    mockNative.onExport = (id: string) => { exported.add(id); };
    for (let i = 0; i < 3; i += 1) {
      await window();
      expect(rows("lease_owner = 'app'")).toBe(0); // nothing is left held when a window ends
      betweenWindows();
    }
    expect(rows("lease_owner = 'ext' AND status = 'pending'")).toBe(6);
    expect([...exported].filter((id) => /^L[0-5]$/.test(id))).toEqual([]);

    // Three are sent, one is too large, one fails, one is forgotten.
    ext("status = 'uploaded', ext_job_id = 'J', host_file_id = 'f', remote_file_id = 'f', lease_owner = NULL, lease_until = NULL WHERE local_id IN ('L0','L1','L2')");
    ext("error_code = 'too_large_for_host', lease_owner = NULL, lease_until = NULL WHERE local_id = 'L3'");
    ext("error_code = 'transport', waiting_reason = 'transport', lease_owner = NULL, lease_until = NULL WHERE local_id = 'L4'");
    ext(`lease_until = ${Date.now() - 1} WHERE local_id = 'L5'`);
    await window();
    betweenWindows();
    await window();
    for (const id of ["L0", "L1", "L2"]) expect(exported.has(id)).toBe(false);
    for (const id of ["L3", "L4", "L5"]) expect(exported.has(id)).toBe(true);
    expect(rows("local_id IN ('L0','L1','L2') AND status = 'uploaded' AND remote_file_id = 'f'")).toBe(3);
    expect(rows("local_id IN ('L3','L4','L5') AND status = 'uploaded'")).toBe(3);
    expect(maxAttempts()).toBe(0);
    expect(storedTwice()).toEqual([]);
  });

  describe("carrying the load", () => {
    const realVersion = Object.getOwnPropertyDescriptor(Platform, "Version");
    beforeEach(async () => {
      Object.defineProperty(Platform, "Version", { configurable: true, get: () => "26.1" });
      jest.spyOn(console, "info").mockImplementation(() => {});
      // One window of the chain's own first: jobs iOS holds when it retires.
      await window();
      // Since then the extension has sent far more than that.
      ext(`status = 'uploaded', ext_job_id = 'J', remote_file_id = 'f', uploaded_at = ${Date.now()} WHERE status = 'pending' AND CAST(substr(local_id, 2) AS INTEGER) >= 200`);
      await setExtState(EXT_STATE_KEYS.lastRunAt, String(Date.now()));
    });
    afterEach(() => {
      __setChainRetirementSwitch(null);
      jest.mocked(console.info).mockRestore();
      if (realVersion) Object.defineProperty(Platform, "Version", realVersion);
      db.exec("DELETE FROM backup_ext_state");
    });

    it("the chain exports and queues nothing new, and still settles what iOS finished", async () => {
      __setChainRetirementSwitch(true);
      const jobs = (await mockNative.pending()).length;
      const { uploaded, pending } = await countByStatus("w1");
      expect(jobs).toBeGreaterThan(0);
      expect(pending).toBeGreaterThan(0);
      const [stageCalls, initCalls] = [mockNative.stageCalls, mockServer.initCalls];
      const exported: string[] = [];
      mockNative.onExport = (id: string) => { exported.push(id); };
      betweenWindows();
      expect((await window()).queued).toBe(0);
      expect(await countByStatus("w1")).toMatchObject({ uploaded: uploaded + jobs, pending, queued: 0 });
      expect(exported).toEqual([]);
      expect(mockServer.initCalls).toBe(initCalls);
      // The Live Photo backfill of what the chain sent goes on.
      expect(mockNative.stageCalls).toBeGreaterThan(stageCalls);
      expect(rows("lease_owner = 'app'")).toBe(0);
      expect(mockNative.staged.size).toBe(0);
    });

    it("takes its work up again for a file only the app can send, or when the extension stops", async () => {
      __setChainRetirementSwitch(true);
      betweenWindows();
      expect((await window()).queued).toBe(0);
      const [one] = await listPlannable("w1", 1, MAX_ATTEMPTS, { excludeNeedsDownload: true });
      ext(`host_excluded = 1 WHERE local_id = '${one.local_id}'`);
      betweenWindows();
      expect((await window()).queued).toBeGreaterThan(0);
      expect(rows(`local_id = '${one.local_id}' AND status = 'queued'`)).toBe(1);
      ext("host_excluded = 0");
      await setExtState(EXT_STATE_KEYS.stoppedReason, "host_token");
      betweenWindows();
      expect((await window()).queued).toBeGreaterThan(0);
    });

    it("with the app open it queues as before", async () => {
      __setChainRetirementSwitch(true);
      expect((await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY })).queued).toBeGreaterThan(0);
    });

    it("a job that finishes with the app on the screen tops the queue up, as before", async () => {
      __setChainRetirementSwitch(true);
      const state = Object.getOwnPropertyDescriptor(AppState, "currentState");
      Object.defineProperty(AppState, "currentState", { configurable: true, value: "active", writable: true });
      try {
        betweenWindows();
        const before = mockQueued.n;
        // No relaunch window: iOS only says that a job is done.
        expect(mockNative.windowOpenedAt).toBe(0);
        mockNative.onJobFinished?.();
        await __settleIdle();
        await whenRunIdle();
        expect(mockQueued.n).toBeGreaterThan(before);
        expect((await mockNative.pending()).length).toBeGreaterThan(0);
      } finally {
        if (state) Object.defineProperty(AppState, "currentState", state);
      }
      // The app leaves the screen, and the next window rests again.
      betweenWindows();
      expect((await window()).queued).toBe(0);
    });

    it("a charge window settles, gives the system's queue nothing new, and is handed back", async () => {
      __setChainRetirementSwitch(true);
      __setChargePauses(60_000, 60 * 60_000);
      const jobs = (await mockNative.pending()).length;
      const { uploaded } = await countByStatus("w1");
      const initCalls = mockServer.initCalls;
      betweenWindows();
      mockWindowOn.open({ kind: "charge", openedAt: Date.now(), deadlineMs: Date.now() + 25 * 60_000 });
      for (let i = 0; i < 400 && mockNative.chargeDone < 1; i += 1) { await __settleIdle(); await whenRunIdle(); await new Promise((r) => setTimeout(r, 5)); }
      expect(mockNative.chargeDone).toBe(1);
      expect(mockServer.initCalls).toBe(initCalls);
      expect(await mockNative.pending()).toEqual([]);
      expect((await countByStatus("w1")).uploaded).toBeGreaterThanOrEqual(uploaded + jobs);
      expect(maxAttempts()).toBe(0);
    });

    it("with the switch as shipped the chain goes on beside it", async () => {
      betweenWindows();
      expect((await window()).queued).toBeGreaterThan(0);
      expect(console.info).not.toHaveBeenCalled();
    });
  });
});

describe("three charge windows between the relaunches", () => {
  it.each([[true], [false]])("moves the originals that are only in iCloud, charges nothing, and leaves the chain running (classifier: %s)", async (classifies) => {
    mockNative.classifies = classifies;
    // The pass wakes on a finished job, not on its own clock.
    __setChargePauses(60_000, 60 * 60_000);
    // A library no three charge windows get to the end of.
    const more = Array.from({ length: 2_400 }, (_, i) => ({ local_id: `L${LOCAL + i}`, filename: `L${LOCAL + i}.jpg`, created_at: LOCAL + i }));
    for (const a of more) mockNative.assets.set(a.local_id, { local: true });
    await seedAssets("w1", more);
    let before = 0;
    for (let i = 0; i < 9; i += 1) {
      if (i % 3 === 2) {
        const uploadedBefore = (await countByStatus("w1")).uploaded;
        await chargeWindow(2);
        // More than a relaunch window could stage, however good it was.
        expect((await countByStatus("w1")).uploaded - uploadedBefore).toBeGreaterThan(Math.floor(STAGING_MS / mockNative.msPerFile) * 2);
      } else {
        await window();
      }
      expect(maxAttempts()).toBe(0);
      expect(errorRows()).toBe(0);
      const counts = await countByStatus("w1");
      expect(counts.uploaded).toBeGreaterThanOrEqual(before);
      before = counts.uploaded;
      if (counts.pending > 0) expect((await mockNative.pending()).length).toBeGreaterThan(0);
      betweenWindows();
    }
    await window();
    // Every iCloud-only original went out in a charge window, and none twice.
    const cloud = db.prepare("SELECT COUNT(*) AS n FROM backup_assets WHERE local_id LIKE 'C%' AND status = 'uploaded'").get() as { n: number };
    expect(cloud.n).toBe(IN_CLOUD);
    expect(storedTwice()).toEqual([]);
    expect(mockNative.chargeAsked).toBeGreaterThan(3);
    const kinds = (await getBackupHistory()).map((r) => r.window_kind);
    expect(kinds.filter((k) => k === "charge")).toHaveLength(3);
    // Ten windows over a library of thousands: past the usual limit on a busy
    // machine, and what a timed out test leaves running fails the next one.
  }, 90_000);

  it("a short window does not ask where the originals are: a refused export says so by itself", async () => {
    mockNative.classifies = true;
    await window();
    const known = db.prepare("SELECT COUNT(*) AS n FROM backup_assets WHERE classified_at IS NOT NULL").get() as { n: number };
    expect(known.n).toBe(0);
    expect((await countByStatus("w1")).needsDownload).toBeGreaterThan(0);
    expect(maxAttempts()).toBe(0);
  });
});

describe("a night on the charger: three windows of four minutes", () => {
  const FOUR_MINUTES = 4 * 60_000;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 30; i += 1) { await __settleIdle(); await whenRunIdle(); await new Promise((r) => setImmediate(r)); }
  };
  const returned = async (count: number): Promise<void> => {
    for (let i = 0; i < 400 && mockNative.chargeDone < count; i += 1) await new Promise((r) => setTimeout(r, 5));
    await settle();
  };
  const cloudRows = (where: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM backup_assets WHERE local_id LIKE 'C%' AND ${where}`).get() as { n: number }).n;

  it("marks the originals that are only in iCloud, downloads them, gives every window back once and charges nothing", async () => {
    const perFile = mockNative.msPerFile;
    mockNative.msPerFile = 3_000;
    mockNative.classifies = true;
    __setChargePauses(60_000, 60 * 60_000);
    // Four hundred photos, every fourth only in iCloud: more than the night can move.
    mockNative.assets.clear();
    db.exec("DELETE FROM backup_assets");
    const library = Array.from({ length: 400 }, (_, i) => {
      const id = `${i % 4 === 0 ? "C" : "L"}${i}`;
      mockNative.assets.set(id, { local: i % 4 !== 0 });
      return { local_id: id, filename: `${id}.jpg`, created_at: i };
    });
    await seedAssets("w1", library);

    let markedBeforeExport = -1;
    let refusedNetwork = 0;
    const watch = (_id: string, allowNetwork: boolean): void => {
      if (markedBeforeExport < 0) markedBeforeExport = cloudRows("needs_download = 1 AND classified_at IS NOT NULL");
      if (!allowNetwork) refusedNetwork += 1;
    };
    try {
      let uploaded = 0;
      for (let night = 1; night <= 3; night += 1) {
        const opened = Date.now();
        mockNative.onExport = watch;
        mockWindowOn.open({ kind: "charge", openedAt: opened, deadlineMs: opened + FOUR_MINUTES });
        await settle();
        expect(Date.now()).toBeLessThanOrEqual(opened + FOUR_MINUTES);
        if (night === 3) {
          // Pulled off the charger in the middle of an export.
          let fired = false;
          mockNative.onExport = (id, allowNetwork) => {
            watch(id, allowNetwork);
            if (!fired) { fired = true; mockWindowOn.expiring({ kind: "charge" }); }
          };
          mockNative.runUploads();
          mockNative.onJobFinished?.();
          await settle();
          expect(fired).toBe(true);
        } else {
          mockNative.runUploads();
          mockNative.onJobFinished?.();
          await settle();
          if (mockNative.chargeDone < night) mockWindowOn.expiring({ kind: "charge" });
        }
        await returned(night);
        expect(mockNative.chargeDone).toBe(night);
        expect(maxAttempts()).toBe(0);
        expect(errorRows()).toBe(0);
        const now = (await countByStatus("w1")).uploaded;
        expect(now).toBeGreaterThan(uploaded);
        uploaded = now;
        mockNative.onExport = null;
        betweenWindows(60 * 60_000);
      }
      expect(markedBeforeExport).toBeGreaterThan(0);
      expect(refusedNetwork).toBe(0);
      expect(cloudRows("status = 'uploaded'")).toBeGreaterThan(0);
      expect(cloudRows("status IN ('uploaded', 'queued') AND needs_download = 1")).toBe(0);
      // What the cut window had in hand is not lost: the next relaunch sends on.
      await window();
      expect(maxAttempts()).toBe(0);
      expect(mockNative.chargeDone).toBe(3);
      expect((await getBackupHistory()).filter((r) => r.window_kind === "charge")).toHaveLength(3);
    } finally {
      mockNative.msPerFile = perFile;
    }
  });
});

describe("the relaunch chain over twenty windows", () => {
  it("queues in every window, charges nothing for what the platform did, and keeps iOS holding a job", async () => {
    let uploadedTotal = 0;
    for (let i = 0; i < WINDOWS; i += 1) {
      // Window 3: the server turns part of the batch away with "not now".
      // Window 6: it asks for a moment at completion.
      if (i === 3) mockServer.refuseOnce = true;
      if (i === 6) mockServer.busyOnce = true;
      const { queued, localPendingBefore } = await window();
      if (localPendingBefore > 0) expect(queued).toBeGreaterThan(0);
      expect(maxAttempts()).toBe(0); // no wait outcome cost a row anything
      expect(errorRows()).toBe(0);
      const counts = await countByStatus("w1");
      uploadedTotal = counts.uploaded;
      // The chain re-arms: iOS still holds a job, so it will relaunch the app.
      expect((await mockNative.pending()).length).toBeGreaterThan(0);
      // Nothing an iCloud-only original did was charged, and it was never exported in a window.
      expect(counts.needsDownload).toBeGreaterThan(0);
      // After window 9 the phone sleeps for a week before iOS gets to the
      // jobs, so every link it holds has run out by then.
      betweenWindows(i === 9 ? 8 * 24 * 3600 * 1000 : undefined);
    }
    // Both kinds of trouble really happened, or the figures above prove nothing.
    expect(mockNative.expiredPuts).toBeGreaterThan(0);
    expect(mockServer.refusedCount).toBe(3);
    // A night of windows moved a meaningful part of the library.
    expect(uploadedTotal).toBeGreaterThan(WINDOWS * 5);
    expect(storedTwice()).toEqual([]);
    // The expired links were re-opened and sent again, not retired: every
    // local photo that was queued before the long sleep is uploaded or queued.
    const stranded = db.prepare("SELECT COUNT(*) AS n FROM backup_assets WHERE status = 'pending' AND waiting_reason = 'expired_link'").get() as { n: number };
    expect(stranded.n).toBe(0);
    // Every staged copy belongs to a job iOS holds or to a result the next settle will read.
    expect(mockNative.staged.size).toBeLessThanOrEqual((await mockNative.pending()).length + mockNative.finished.length);
  });

  it("a reboot that loses the finished jobs does not send their photos again", async () => {
    const { queued } = await window();
    expect(queued).toBeGreaterThan(0);
    betweenWindows();
    // Uploaded, and nothing on the phone says so any more.
    mockNative.finished = [];
    await window();
    expect((await countByStatus("w1")).uploaded).toBeGreaterThanOrEqual(queued);
    for (let i = 0; i < 3; i += 1) { betweenWindows(); await window(); }
    expect(storedTwice()).toEqual([]);
    expect(maxAttempts()).toBe(0);
  });

  it("sizes the batch to the window: a slow library stages fewer files and still queues before the deadline", async () => {
    mockNative.msPerFile = 2_500;
    const { queued } = await window();
    expect(queued).toBeGreaterThan(0);
    expect(queued).toBeLessThan(10);
    expect(maxAttempts()).toBe(0);
  });

  it("leaves an iCloud-only original for a run that may download, and sends it then", async () => {
    mockNative.assets.clear();
    db.exec("DELETE FROM backup_assets");
    mockNative.assets.set("C0", { local: false });
    await seedAssets("w1", [{ local_id: "C0", filename: "C0.jpg", created_at: 1 }]);
    const { queued } = await window();
    expect(queued).toBe(0);
    expect(await countByStatus("w1")).toMatchObject({ pending: 1, needsDownload: 1 });
    expect(maxAttempts()).toBe(0);
    // The app opened (or a charge window): downloads allowed, no deadline.
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(out.queued).toBe(1);
    expect(await countByStatus("w1")).toMatchObject({ queued: 1, needsDownload: 0 });
  });

  it("shows the window on the dashboard: files that finished, not the wakes that found nothing", async () => {
    await window();
    betweenWindows();
    const uploadedBefore = (await countByStatus("w1")).uploaded;
    await window();
    const finished = (await countByStatus("w1")).uploaded - uploadedBefore;
    expect(finished).toBeGreaterThan(0);
    expect(lastBackgroundRun(await getBackupHistory(), Date.now())).toMatchObject({ files: finished });
    // A wake before the first unlock settles and plans nothing, and hides nothing.
    betweenWindows();
    mockPhone.session = "locked";
    await window({ settles: 0 });
    expect(lastBackgroundRun(await getBackupHistory(), Date.now())).toMatchObject({ files: finished });
  });

  it("gets new links for jobs iOS sat on for a week, without sending a file twice", async () => {
    const first = await window();
    expect(first.queued).toBeGreaterThan(0);
    // Low Power Mode: the jobs never started, and their links have run out.
    mockClock.advance(8 * 24 * 3600 * 1000);
    await window();
    expect(mockServer.resigned).toBe(first.queued);
    expect(mockServer.sessions.size).toBe(mockServer.nextSession - 1);
    betweenWindows();
    expect(mockNative.expiredPuts).toBe(0);
    await window();
    expect((await countByStatus("w1")).uploaded).toBeGreaterThanOrEqual(first.queued);
    expect(maxAttempts()).toBe(0);
  });

  it.each([["the server pauses writes", "paused"], ["the server does not answer", "outage"]] as const)(
    "when %s, the window's exports are kept and the next window queues them", async (_name, how) => {
      mockServer.initFails = how;
      const { queued } = await window();
      expect(queued).toBe(0);
      const carried = (await countByStatus("w1")).pending - (await listPlannable("w1", 10_000, MAX_ATTEMPTS)).filter((r) => !r.staged_path).length;
      expect(carried).toBeGreaterThan(0);
      expect(maxAttempts()).toBe(0);
      expect(errorRows()).toBe(0);
      betweenWindows();
      const next = await window();
      expect(next.queued).toBeGreaterThanOrEqual(carried);
      expect(mockNative.staged.size).toBe((await mockNative.pending()).length);
    });

  it("a wake before the first unlock charges nothing and leaves the finished jobs for the next one", async () => {
    await window();
    betweenWindows();
    const held = mockNative.finished.length;
    expect(held).toBeGreaterThan(0);
    mockPhone.session = "locked";
    expect((await window({ settles: 0 })).queued).toBe(0);
    expect(mockNative.finished.length).toBe(held);
    mockPhone.session = "ready";
    expect((await window()).queued).toBeGreaterThan(0);
    expect((await countByStatus("w1")).uploaded).toBe(held);
    expect(maxAttempts()).toBe(0);
  });

  it("off Wi-Fi with Wi-Fi only, the window still queues, for later over Wi-Fi", async () => {
    mockPhone.onWifi = false;
    const enqueue = jest.spyOn(mockNative, "enqueue");
    try {
      expect((await window()).queued).toBeGreaterThan(0);
      expect(enqueue.mock.calls.every((c) => (c as unknown[])[1] === false)).toBe(true);
    } finally {
      enqueue.mockRestore();
    }
  });
});
