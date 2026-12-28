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

const mockServer = {
  nextSession: 1,
  /** Presigned links live this long (the server's TTL after Phase 0). */
  ttlS: 7 * 24 * 3600 - 3600,
  sessions: new Map<string, { expiresAt: number; uploaded: boolean; done: boolean }>(),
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
        mockServer.sessions.set(id, { expiresAt, uploaded: false, done: false });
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
  /** Uploads that answered 403 because their link had run out. */
  expiredPuts: 0,
  windowOpenedAt: 0,
  onJobFinished: null as null | (() => void),
  reset() { this.expiredPuts = 0; this.windowOpenedAt = 0; this.assets.clear(); this.staged.clear(); this.jobs.clear(); this.finished = []; this.reads = 0; this.stageCalls = 0; },
  async stage(reqs: { localId: string; kind: string }[], options?: { deadlineMs?: number; allowNetwork?: boolean }) {
    this.stageCalls += 1;
    const staged: unknown[] = [];
    const failed: unknown[] = [];
    for (const r of reqs) {
      if (r.kind === "pairedVideo") { failed.push({ localId: r.localId, kind: r.kind, reason: "unreadable" }); continue; }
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
  return { ...actual, backgroundUploadNative: () => mockNative };
});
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
jest.mock("../folders", () => ({ resolveBackupFolder: jest.fn(async () => "fld_1") }));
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
  setBackupPumpDeadline: jest.fn(), isBackupPumpPastDeadline: () => false,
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

import { DatabaseSync } from "node:sqlite";
import { memoryDatabase } from "../testing/memorySqlite";
import { queueNextBatch, __resetTransportState } from "./backgroundTransport";
import { startBackgroundUploadEvents, __settleIdle } from "../background";
import { openLedger, seedAssets, listPlannable, countByStatus } from "../ledger";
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
    // The expired links were re-opened and sent again, not retired: every
    // local photo that was queued before the long sleep is uploaded or queued.
    const stranded = db.prepare("SELECT COUNT(*) AS n FROM backup_assets WHERE status = 'pending' AND waiting_reason = 'expired_link'").get() as { n: number };
    expect(stranded.n).toBe(0);
    // Every staged copy belongs to a job iOS holds or to a result the next settle will read.
    expect(mockNative.staged.size).toBeLessThanOrEqual((await mockNative.pending()).length + mockNative.finished.length);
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
