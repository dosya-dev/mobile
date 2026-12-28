/**
 * The engine whole: background.ts, the orchestrator, the overnight session,
 * the upload pump, its completion handling, the policy, the transport and the
 * ledger (over SQLite) are the real ones. The photo library, the network calls
 * and the native modules are stand-ins.
 */
const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));
const mockKeychain = new Map<string, string>();
jest.mock("@/lib/keychain", () => ({
  getItem: jest.fn(async (k: string) => mockKeychain.get(k) ?? null),
  setItem: jest.fn(async (k: string, v: string) => { mockKeychain.set(k, v); }),
  deleteItem: jest.fn(async (k: string) => { mockKeychain.delete(k); }),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn(async () => false) }));
jest.mock("expo-background-task", () => ({ registerTaskAsync: jest.fn(), unregisterTaskAsync: jest.fn(), BackgroundTaskResult: { Success: 1, Failed: 2 } }));
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => ({ remove: jest.fn() })), MediaType: { photo: "photo", video: "video" } }));
const mockPhone = { charging: true, onWifi: true };
jest.mock("expo-battery", () => ({
  BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 },
  getBatteryStateAsync: jest.fn(async () => (mockPhone.charging ? 2 : 1)),
  getPowerStateAsync: jest.fn(async () => ({ batteryState: mockPhone.charging ? 2 : 1, batteryLevel: 0.9, lowPowerMode: false })),
  isLowPowerModeEnabledAsync: jest.fn(async () => false),
  addBatteryStateListener: jest.fn(() => ({ remove() {} })), addLowPowerModeListener: jest.fn(() => ({ remove() {} })),
}));
jest.mock("expo-network", () => ({
  NetworkStateType: { WIFI: "WIFI", CELLULAR: "CELLULAR" },
  getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, type: mockPhone.onWifi ? "WIFI" : "CELLULAR" })),
  addNetworkStateListener: jest.fn(() => ({ remove() {} })),
}));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "dosm_tok", useAuthStore: { getState: () => ({ hydrateForBackground: async () => "ready" }) } }));
jest.mock("./folders", () => ({ resolveBackupFolder: jest.fn(async () => "fld_1") }));
jest.mock("./livePhoto", () => ({
  livePhotoLedgerId: (id: string) => `${id}#video`, isLivePhotoLedgerId: (id: string) => id.endsWith("#video"),
  resolvePairedVideo: jest.fn(async () => null), discardLivePhotoTemp: jest.fn(),
}));
jest.mock("./cleanup", () => ({ queueDeleteAfterBackup: jest.fn(), flushDeleteAfterBackup: jest.fn(async () => 0), clearDeleteQueue: jest.fn() }));
jest.mock("./albumDefaults", () => ({ ensureAlbumDefaults: jest.fn(async () => {}) }));
jest.mock("./foregroundService", () => ({
  startBackupService: jest.fn(), startBackupServiceSoon: jest.fn(), updateBackupService: jest.fn(), stopBackupService: jest.fn(), flushPendingBackupService: jest.fn(),
}));
jest.mock("./fingerprint", () => ({ computeFingerprint: jest.fn(async (uri: string) => `fp:${uri}`) }));
jest.mock("./api", () => ({ checkFingerprints: jest.fn(async () => ({})), recordFingerprint: jest.fn(async () => {}), resignDirect: jest.fn(async () => ({ uploads: [], refused: [] })) }));
jest.mock("./reminders", () => ({ syncBackupReminders: jest.fn(async () => {}) }));

/** The photo library, newest first. */
const mockLibrary = { photos: [] as { id: string; createdAt: number }[], onPage: null as null | ((n: number) => void) };
const mockAsset = (p: { id: string; createdAt: number }) => ({ id: p.id, filename: `${p.id}.jpg`, createdAt: p.createdAt, modifiedAt: 0, mediaType: "photo" as const });
jest.mock("./scanner", () => ({
  hasPhotoAccess: jest.fn(async () => true),
  scanAssets: jest.fn(async (onBatch: (a: unknown[]) => Promise<void>, o: { createdAfter?: number }) => {
    const photos = mockLibrary.photos.filter((p) => o.createdAfter === undefined || p.createdAt > o.createdAfter);
    for (let i = 0; i < photos.length; i += 100) {
      mockLibrary.onPage?.(i / 100);
      await onBatch(photos.slice(i, i + 100).map(mockAsset));
    }
    return true;
  }),
  resolveAsset: jest.fn(async (a: { id: string }) => ({ asset: { ...a, uri: `file://${a.id}`, size: 1_000 } })),
}));

/** Every upload this process sent, by photo. */
const mockSent = { ids: [] as string[], startedAt: [] as number[], ms: 0, onStart: null as null | (() => void) };
jest.mock("@/upload/runner", () => ({
  uploadOne: jest.fn(async (item: { id: string; name: string }) => {
    mockSent.startedAt.push(Date.now());
    mockSent.onStart?.();
    await new Promise((r) => setTimeout(r, mockSent.ms));
    // Stop takes the item out of the list, which cancels its request.
    const { useUploadStore: store } = jest.requireActual<typeof import("@/upload/store")>("@/upload/store");
    if (!store.getState().items.some((i) => i.id === item.id)) throw new Error("cancelled");
    mockSent.ids.push(item.name.replace(".jpg", ""));
    return { fileId: `file_${item.name}`, sizeBytes: 1_000 };
  }),
}));
jest.mock("@/upload/resumable", () => ({ uploadResumable: jest.fn(async () => "file_big"), UploadWindowClosedError: class extends Error {} }));
jest.mock("@/files/posterOnUpload", () => ({ startPosterOnUpload: jest.fn() }));
let mockSession = 0;
jest.mock("@/api", () => ({
  ApiError: jest.requireActual("@/api/errors").ApiError,
  apiRequest: jest.fn(async (path: string, o: { body: { files?: { client_ref: string }[]; sessions?: { session_id: string }[] } }) => {
    if (path === "/api/upload/init-batch") {
      return { ok: true, refused: [], uploads: o.body.files!.map((f) => { mockSession += 1; return { client_ref: f.client_ref, session_id: `upl_${mockSession}`, url: "https://storage.test/x", headers: {}, expires_at: Math.floor(Date.now() / 1000) + 86_400 }; }) };
    }
    if (path === "/api/upload/complete-direct") return { ok: true, completed: [], refused: o.body.sessions!.map((s) => ({ session_id: s.session_id, code: "not_uploaded", error: "" })) };
    return { ok: true };
  }),
}));

/** iOS's side: it takes jobs and, as at night without a window, runs none. */
const mockIos = {
  present: false, jobs: new Set<string>(), staged: new Set<string>(), stagedIds: [] as string[], done: 0,
  onJobFinished: () => {},
  native: {
    scheduleChargeWindow: async () => true,
    stage: async (reqs: { localId: string; kind: string }[]) => {
      const originals = reqs.filter((r) => r.kind === "original");
      for (const r of originals) { mockIos.staged.add(`/s/${r.localId}`); mockIos.stagedIds.push(r.localId); }
      return {
        staged: originals.map((r) => ({ localId: r.localId, kind: r.kind, path: `/s/${r.localId}`, size: 1_000, filename: `${r.localId}.jpg`, mime: "image/jpeg", elapsedMs: 1 })),
        failed: reqs.filter((r) => r.kind !== "original").map((r) => ({ localId: r.localId, kind: r.kind, reason: "unreadable" })),
      };
    },
    enqueue: async (jobs: { jobId: string }[]) => { for (const j of jobs) mockIos.jobs.add(j.jobId); },
    pending: async () => [...mockIos.jobs].map((jobId) => ({ jobId, state: "queued", bytesSent: 0, bytesTotal: 1 })),
    drain: async () => [], drainKeep: async () => [], ack: async () => {},
    cancel: async (ids: string[]) => { for (const id of ids) mockIos.jobs.delete(id); },
    stagingUsage: async () => ({ bytes: mockIos.staged.size * 1_000, files: mockIos.staged.size, bigFiles: 0, bigBytes: 0 }),
    removeStaged: async (paths: string[]) => { for (const p of paths) mockIos.staged.delete(p); },
    sweepStaging: async () => {},
    addListener: (_e: string, fn: () => void) => { mockIos.onJobFinished = fn; return { remove() {} }; },
  },
};
// No value: the imports below, and with them the subscriptions, run first.
// eslint-disable-next-line no-var
var mockOn: Record<string, (e: unknown) => void>;
jest.mock("../../modules/dosya-background-upload", () => ({
  ...jest.requireActual("../../modules/dosya-background-upload"),
  backgroundUploadNative: () => (mockIos.present ? mockIos.native : null),
  onChargeWindow: (fn: (e: unknown) => void) => { (mockOn ??= {}).charge = fn; return () => {}; },
  onChargeWindowExpiring: (fn: (e: unknown) => void) => { (mockOn ??= {}).expiring = fn; return () => {}; },
  chargeWindowDoneSafe: () => { mockIos.done += 1; }, scheduleChargeWindowSafe: async () => true, scheduleRefreshSafe: async () => true, classifyAssetsSafe: async () => null,
}));
const mockWorker = { present: false, answers: [] as string[] };
jest.mock("../../modules/dosya-backup-service", () => ({
  isBackupWorkerAvailable: () => mockWorker.present, scheduleWorkerSafe: async () => true, cancelWorkerSafe: async () => {}, armMediaTriggerSafe: async () => true,
  workerWindowRemainingMsSafe: () => 60_000, workerWindowDoneSafe: (r: string) => { mockWorker.answers.push(r); },
  onWorkerWindow: (fn: (e: unknown) => void) => { (mockOn ??= {}).worker = fn; return () => {}; },
}));

import { DatabaseSync } from "node:sqlite";
import { AppState } from "react-native";
import { memoryDatabase } from "./testing/memorySqlite";
import { startBackgroundUploadEvents, runBackupIfAllowed, __setChargePauses, __settleIdle } from "./background";
import { __resetBackupCompletion, whenCompletionsRecorded } from "./completion";
import { getBackupHistory } from "./history";
import { countByStatus, getScanProgress, openLedger, seedAssets } from "./ledger";
import { clearManualStop, runBackup, stopBackup, whenRunIdle } from "./orchestrator";
import { runOvernightSession, __setOvernightPauses } from "./overnight";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "./settings";
import { __resetTransportState } from "./transport/backgroundTransport";
import { getWatermark } from "./watermark";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { drainPump, setBackupPumpDeadline } from "@/upload/controller";
import { useUploadStore } from "@/upload/store";
import { useUploadBlock } from "@/upload/uploadBlock";

const db = new DatabaseSync(":memory:");
mockDb.current = memoryDatabase(db);
const NEWEST = 1_700_000_000;
const photos = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, createdAt: NEWEST - i }));
const until = async (ok: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const rows = (where: string): string[] => (db.prepare(`SELECT local_id FROM backup_assets WHERE ${where} ORDER BY local_id`).all() as { local_id: string }[]).map((r) => r.local_id);
const sentOnce = (): void => { expect(new Set(mockSent.ids).size).toBe(mockSent.ids.length); };
const charged = (): string[] => rows("attempts > 0 OR status = 'error'");

const front = AppState.currentState;
beforeEach(async () => {
  (AppState as { currentState: string }).currentState = "background";
  await whenRunIdle();
  setBackupPumpDeadline(null);
  __resetTransportState();
  __resetBackupCompletion();
  mockKeychain.clear();
  db.exec("DROP TABLE IF EXISTS backup_assets; DROP TABLE IF EXISTS backup_runs; DROP TABLE IF EXISTS backup_scan_progress");
  await openLedger();
  Object.assign(mockSent, { ids: [], startedAt: [], ms: 0, onStart: null });
  Object.assign(mockIos, { present: false, stagedIds: [], done: 0 });
  mockIos.jobs.clear();
  mockIos.staged.clear();
  Object.assign(mockWorker, { present: false, answers: [] });
  Object.assign(mockPhone, { charging: true, onWifi: true });
  mockLibrary.photos = [];
  mockLibrary.onPage = null;
  useUploadStore.setState({ items: [] });
  useUploadBlock.setState({ reason: null });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }, hydrated: true });
  clearManualStop();
});
afterAll(() => { (AppState as { currentState: string }).currentState = front; });

describe("the Android worker", () => {
  /** A window with `ms` of it for starting uploads. */
  const window = async (ms: number, charging = true): Promise<number> => {
    const before = mockWorker.answers.length;
    const openedAt = Date.now();
    mockOn.worker({ openedAt, deadlineMs: openedAt + 30_000 + ms, charging, source: "periodic" });
    await until(() => mockWorker.answers.length > before);
    return openedAt + ms;
  };

  it("a window that closes on a full queue starts nothing past its deadline, charges nothing, and the next one goes on", async () => {
    mockWorker.present = true;
    mockLibrary.photos = photos(30);
    mockSent.ms = 120;
    const deadline = await window(500);
    await whenCompletionsRecorded();
    expect(mockSent.ids.length).toBeGreaterThan(0);
    expect(mockSent.ids.length).toBeLessThan(30);
    expect(Math.max(...mockSent.startedAt)).toBeLessThanOrEqual(deadline + 20);
    expect(charged()).toEqual([]);
    expect(rows("status = 'uploaded'")).toEqual([...mockSent.ids].sort());
    expect((await countByStatus("w1")).pending).toBe(30 - mockSent.ids.length);
    expect((await getBackupHistory()).find((r) => r.window_kind === "worker")).toMatchObject({ settled: mockSent.ids.length, outcome: "deadline" });

    mockSent.ms = 0;
    await window(20_000);
    expect(rows("status = 'uploaded'")).toHaveLength(30);
    expect(charged()).toEqual([]);
    sentOnce();
    expect(mockWorker.answers).toEqual(["ok", "ok"]);
  });

  it("does nothing where the user's settings do not allow it, whatever Android let through", async () => {
    mockWorker.present = true;
    mockLibrary.photos = photos(5);
    mockPhone.onWifi = false;
    await window(5_000);
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, chargingOnly: true } });
    Object.assign(mockPhone, { onWifi: true, charging: false });
    await window(5_000, false);
    expect(mockSent.ids).toEqual([]);
    // Off the charger is fine with the switch off, which is the default.
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true } });
    await window(5_000, false);
    expect(mockSent.ids).toHaveLength(5);
  });
});

describe("the overnight session", () => {
  beforeEach(() => { __setOvernightPauses(10, 5); (AppState as { currentState: string }).currentState = "active"; });

  it("sends the whole library once, while finished jobs and automatic runs keep knocking", async () => {
    mockIos.present = true;
    mockLibrary.photos = photos(40);
    mockSent.ms = 10;
    startBackgroundUploadEvents();
    const answers: string[] = [];
    let knocks = 0;
    mockSent.onStart = () => {
      if ((knocks += 1) % 8 !== 0) return;
      mockIos.onJobFinished();
      void runBackupIfAllowed().then((o) => answers.push(o));
    };
    expect(await runOvernightSession()).toBe("done");
    await __settleIdle();
    await until(() => answers.length === Math.floor(knocks / 8));
    expect(new Set(answers)).toEqual(new Set(["skipped-busy"]));
    expect(mockIos.stagedIds).toEqual([]);
    expect(mockSent.ids).toHaveLength(40);
    sentOnce();
    expect(rows("status = 'uploaded'")).toHaveLength(40);
    expect((await getBackupHistory()).filter((r) => r.window_kind === "overnight").map((r) => r.settled)).toEqual([40]);
    // Over: automatic runs are welcome again.
    expect(await runBackupIfAllowed()).toBe("ran");
  });

  it("stopped half-way, it leaves the rest pending and uncharged", async () => {
    mockLibrary.photos = photos(30);
    mockSent.ms = 20;
    const abort = new AbortController();
    mockSent.onStart = () => { if (mockSent.startedAt.length === 5) abort.abort(); };
    expect(await runOvernightSession({ signal: abort.signal })).toBe("stopped");
    await drainPump(Date.now() + 5_000);
    await whenCompletionsRecorded();
    expect(mockSent.ids.length).toBeLessThan(15);
    expect((await countByStatus("w1")).pending + mockSent.ids.length).toBe(rows("1 = 1").length);
    expect(charged()).toEqual([]);
    mockSent.onStart = null;
    expect(await runOvernightSession()).toBe("done");
    expect(mockSent.ids).toHaveLength(30);
    sentOnce();
  });
});

describe("an iOS charge window", () => {
  it("gives iOS a full queue and uploads the rest itself, no photo by both", async () => {
    mockIos.present = true;
    __setChargePauses(10, 60);
    const library = photos(260);
    mockLibrary.photos = library;
    await seedAssets("w1", library.map((p) => ({ local_id: p.id, filename: `${p.id}.jpg`, created_at: p.createdAt })));
    mockOn.charge({ kind: "charge", openedAt: Date.now(), deadlineMs: Date.now() + 20 * 60_000 });
    await until(() => mockIos.done === 1);
    expect(mockIos.jobs.size).toBe(200);
    expect(mockSent.ids).toHaveLength(60);
    sentOnce();
    expect(mockSent.ids.filter((id) => mockIos.stagedIds.includes(id))).toEqual([]);
    expect(await countByStatus("w1")).toMatchObject({ uploaded: 60, queued: 200, pending: 0, error: 0 });
    expect((await getBackupHistory()).find((r) => r.window_kind === "charge")).toMatchObject({ settled: 60, queued: 260, outcome: "ran" });
  });
});

describe("the full reconcile with uploads from this process", () => {
  it("cut off, it keeps its place; resumed, it sends what it owed, and is over only once the uploads are in", async () => {
    mockLibrary.photos = photos(900);
    mockLibrary.onPage = (n) => { if (n === 7) stopBackup(); };
    await runBackup("w1", undefined, { auto: true });
    await drainPump(Date.now() + 5_000);
    await whenCompletionsRecorded();
    const place = await getScanProgress("w1");
    expect(JSON.parse(place!.cursor!).before).toBeLessThanOrEqual(NEWEST - 499);
    expect(await getWatermark("w1")).toBeNull();
    const owed = rows("status = 'pending'");
    expect(owed.length).toBeGreaterThan(0);

    mockLibrary.onPage = null;
    mockSent.ms = 5;
    const already = new Set(mockSent.ids);
    await runBackup("w1", undefined, { auto: true });
    // The scan is over and its last uploads are not: nothing is final yet.
    expect(useUploadStore.getState().items.some((i) => i.status === "uploading" || i.status === "queued")).toBe(true);
    expect(await getScanProgress("w1")).not.toBeNull();
    expect(await getWatermark("w1")).toBeNull();
    // What was owed went first.
    expect(mockSent.ids.filter((id) => !already.has(id)).slice(0, 5).every((id) => owed.includes(id))).toBe(true);

    await drainPump(Date.now() + 10_000);
    for (let i = 0; i < 100 && (await getScanProgress("w1")) !== null; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(await getScanProgress("w1")).toBeNull();
    expect((await getWatermark("w1"))?.newestCreatedAt).toBe(NEWEST);
    expect(rows("status = 'uploaded'")).toHaveLength(900);
    sentOnce();
    expect(charged()).toEqual([]);
  });
});
