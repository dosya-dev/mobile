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
jest.mock("./folders", () => ({ resolveBackupFolder: jest.fn(async () => "fld_1"), forgetFolderIfGone: jest.fn(async () => {}) }));
jest.mock("./livePhoto", () => ({
  livePhotoLedgerId: (id: string) => `${id}#video`, isLivePhotoLedgerId: (id: string) => id.endsWith("#video"),
  resolvePairedVideo: jest.fn(async (a: { id: string }) => (a.id.startsWith("motion") ? { uri: `file://${a.id}.mp4`, size: 1_000, name: `${a.id}#video.jpg` } : null)), discardLivePhotoTemp: jest.fn(),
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
const mockLibrary = { photos: [] as { id: string; createdAt: number }[], onPage: null as null | ((n: number) => void), msPerPage: 0, albums: {} as Record<string, string> };
const mockAsset = (p: { id: string; createdAt: number }) => ({ id: p.id, filename: `${p.id}.jpg`, createdAt: p.createdAt, modifiedAt: 0, mediaType: "photo" as const });
jest.mock("./scanner", () => ({
  hasPhotoAccess: jest.fn(async () => true),
  scanAssets: jest.fn(async (onBatch: (a: unknown[]) => Promise<void | boolean>, o: { createdAfter?: number }) => {
    const photos = mockLibrary.photos.filter((p) => o.createdAfter === undefined || p.createdAt > o.createdAfter);
    for (let i = 0; i < photos.length; i += 100) {
      mockLibrary.onPage?.(i / 100);
      if (mockLibrary.msPerPage) await new Promise((r) => setTimeout(r, mockLibrary.msPerPage));
      if ((await onBatch(photos.slice(i, i + 100).map(mockAsset))) === false) return false;
    }
    return true;
  }),
  albumOfAsset: jest.fn(async (id: string) => mockLibrary.albums[id] ?? null),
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
/** Uploads the worker opened, and what the server says of them. Null: none. */
let mockStored = null as null | { asked: string[]; refused: Record<string, string> };
jest.mock("@/api", () => ({
  ApiError: jest.requireActual("@/api/errors").ApiError,
  apiRequest: jest.fn(async (path: string, o: { body: { files?: { client_ref: string }[]; sessions?: { session_id: string }[] } }) => {
    if (path === "/api/upload/init-batch") {
      return { ok: true, refused: [], uploads: o.body.files!.map((f) => { mockSession += 1; return { client_ref: f.client_ref, session_id: `upl_${mockSession}`, url: "https://storage.test/x", headers: {}, expires_at: Math.floor(Date.now() / 1000) + 86_400 }; }) };
    }
    if (path === "/api/upload/complete-direct" && mockStored) {
      mockStored.asked.push(...o.body.sessions!.map((s) => s.session_id));
      const code = (s: string): string | undefined => mockStored!.refused[s];
      return {
        ok: true,
        completed: o.body.sessions!.filter((s) => !code(s.session_id)).map((s) => ({ session_id: s.session_id, file_id: `f_${s.session_id}`, version: 1, size_bytes: 1 })),
        refused: o.body.sessions!.filter((s) => code(s.session_id)).map((s) => ({ session_id: s.session_id, code: code(s.session_id), error: "You've used 10 GB of 10 GB across all your workspaces." })),
      };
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
/** `opened`: windows handed to the engine; each answers exactly once. */
const mockWorker = { present: false, own: false, opened: 0, answers: [] as string[] };
jest.mock("../../modules/dosya-backup-service", () => ({
  isWorkerConfigSupported: () => mockWorker.own,
  readNativePass: (e: { nativePass: unknown }) => e.nativePass,
  isBackupWorkerAvailable: () => mockWorker.present, scheduleWorkerSafe: async () => true, cancelWorkerSafe: async () => {}, armMediaTriggerSafe: async () => true,
  workerWindowRemainingMsSafe: () => 60_000, workerWindowDoneSafe: (r: string) => { mockWorker.answers.push(r); },
  onWorkerWindow: (fn: (e: unknown) => void) => { (mockOn ??= {}).worker = fn; return () => {}; },
}));

import { DatabaseSync } from "node:sqlite";
import { AppState, Platform } from "react-native";
import { memoryDatabase } from "./testing/memorySqlite";
import { startBackgroundUploadEvents, runBackupIfAllowed, __setChargePauses, __settleIdle } from "./background";
import { __resetBackupCompletion, whenCompletionsRecorded } from "./completion";
import { getBackupHistory } from "./history";
import { countByStatus, getScanProgress, openLedger, seedAssets, setStatus } from "./ledger";
import { clearManualStop, runBackup, stopBackup, whenRunIdle } from "./orchestrator";
import { runOvernightSession, __setOvernightPauses } from "./overnight";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "./settings";
import { __resetTransportState } from "./transport/backgroundTransport";
import { getWatermark } from "./watermark";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { drainPump, setBackupPumpDeadline } from "@/upload/controller";
import { useUploadStore } from "@/upload/store";
import { useUploadBlock } from "@/upload/uploadBlock";
import { setItem } from "@/lib/keychain";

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
  // A window the last test gave up on still answers: not into this test's count.
  await until(() => mockWorker.answers.length >= mockWorker.opened, 60_000);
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
  Object.assign(mockWorker, { present: false, own: false, opened: 0, answers: [] });
  mockStored = null;
  Object.assign(mockPhone, { charging: true, onWifi: true });
  mockLibrary.photos = [];
  mockLibrary.onPage = null;
  mockLibrary.msPerPage = 0;
  mockLibrary.albums = {};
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
    const openedAt = Date.now();
    mockWorker.opened += 1;
    mockOn.worker({ openedAt, deadlineMs: openedAt + 30_000 + ms, charging, source: "periodic" });
    await until(() => mockWorker.answers.length >= mockWorker.opened);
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

describe("after a pass of the worker's own", () => {
  it("sends what is left: not what the worker has uploaded, holds or put off", async () => {
    mockWorker.present = true;
    mockLibrary.photos = photos(4);
    await seedAssets("w1", ["p0", "p1", "held", "waits", "owed"].map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: NEWEST - i })));
    const hour = Date.now() + 3_600_000;
    db.exec(`UPDATE backup_assets SET status = 'uploaded', remote_file_id = 'f0' WHERE local_id = 'p0'`);
    db.exec(`UPDATE backup_assets SET lease_owner = 'worker', lease_until = ${hour} WHERE local_id = 'held'`);
    db.exec(`UPDATE backup_assets SET waiting_reason = 'server_error', waiting_until = ${hour}, wait_count = 1 WHERE local_id = 'waits'`);
    const openedAt = Date.now();
    mockWorker.opened += 1;
    mockOn.worker({ openedAt, deadlineMs: openedAt + 50_000, charging: true, source: "periodic" });
    await until(() => mockWorker.answers.length >= mockWorker.opened);
    expect([...mockSent.ids].sort()).toEqual(["owed", "p1", "p2", "p3"]);
    expect(rows("status = 'pending'")).toEqual(["held", "waits"]);
    expect(rows(`lease_owner = 'worker' AND lease_until = ${hour}`)).toEqual(["held"]);
    expect((await countByStatus("w1")).leasedByWorker).toBe(1);
    expect(charged()).toEqual([]);
  });
});

describe("beside a worker that backs up by itself", () => {
  const os = Platform.OS;
  beforeAll(() => { Object.defineProperty(Platform, "OS", { value: "android", configurable: true }); });
  afterAll(() => { Object.defineProperty(Platform, "OS", { value: os, configurable: true }); });
  beforeEach(() => { Object.assign(mockWorker, { present: true, own: true }); });
  const window = async (ms: number, extra: Record<string, unknown> = {}): Promise<void> => {
    const openedAt = Date.now();
    mockWorker.opened += 1;
    mockOn.worker({ openedAt, deadlineMs: openedAt + 30_000 + ms, charging: true, source: "periodic", ...extra });
    await until(() => mockWorker.answers.length >= mockWorker.opened);
    await whenCompletionsRecorded();
  };
  const put = async (id: string, change = "1 = 1"): Promise<void> => {
    await seedAssets("w1", [{ local_id: id, filename: `${id}.jpg`, created_at: NEWEST }]);
    if (change !== "1 = 1") db.exec(`UPDATE backup_assets SET ${change} WHERE local_id = '${id}'`);
  };
  /** The library has been looked through a moment ago. */
  const lookedAt = async (): Promise<void> => {
    await setItem("dosya.backup.watermarks", JSON.stringify({ w1: { newestCreatedAt: NEWEST, lastFullScanAt: Math.floor(Date.now() / 1000) } }));
  };

  it("a first backup with the app closed: windows put the whole library into the ledger, each from where the last one stopped", async () => {
    mockLibrary.photos = photos(1_200);
    mockLibrary.msPerPage = 60;
    mockSent.ms = 1;
    await window(400);
    const first = rows("1 = 1").length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(1_200);
    // The time was for looking: nothing was sent, and the place is kept.
    expect(mockSent.ids).toEqual([]);
    expect(JSON.parse((await getScanProgress("w1"))!.cursor!).before).toBeLessThan(NEWEST);
    expect(await getWatermark("w1")).toBeNull();

    mockLibrary.msPerPage = 0;
    await window(20_000);
    expect(rows("1 = 1")).toHaveLength(1_200);
    expect(await getScanProgress("w1")).toBeNull();
    expect((await getWatermark("w1"))?.newestCreatedAt).toBe(NEWEST);
    // The rest of the window sends them, from the ledger: more than one page.
    expect(rows("status = 'uploaded'")).toHaveLength(1_200);
    sentOnce();
    expect(charged()).toEqual([]);
  }, 40_000);

  it("the library known, a window cut short leaves the rest to the worker and to the next one", async () => {
    mockLibrary.photos = photos(60);
    mockSent.ms = 100;
    await window(600);
    expect(rows("1 = 1")).toHaveLength(60);
    expect(await getWatermark("w1")).not.toBeNull();
    const sent = mockSent.ids.length;
    expect(sent).toBeLessThan(60);
    mockSent.ms = 1;
    await window(20_000);
    expect(mockSent.ids).toHaveLength(60);
    sentOnce();
  });

  it("an upload the worker had to leave between the file and its registration is asked about, not sent again", async () => {
    await lookedAt();
    const opened = (s: string, uri: string) => `session_id = '${s}', fingerprint = 'fp:file://${uri}'`;
    await put("there", opened("s1", "there"));
    await put("lost", opened("s2", "lost"));
    await put("edited", opened("s3", "other"));
    await put("busy", opened("s4", "busy"));
    mockStored = { asked: [], refused: { s2: "not_uploaded", s4: "busy" } };
    await window(5_000);
    expect(mockStored.asked.sort()).toEqual(["s1", "s2", "s4"]);
    expect(mockSent.ids.sort()).toEqual(["edited", "lost"]);
    expect(rows("remote_file_id = 'f_s1' AND status = 'uploaded'")).toEqual(["there"]);
    // Registered by the server another time: held, with its upload.
    expect(rows("status = 'pending' AND session_id = 's4' AND waiting_until IS NOT NULL")).toEqual(["busy"]);
    expect(charged()).toEqual([]);
  });

  it("an account that is full says so there as well, and stops the backup", async () => {
    await lookedAt();
    await put("there", "session_id = 's1', fingerprint = 'fp:file://there'");
    await put("other");
    mockStored = { asked: [], refused: { s1: "quota" } };
    await window(5_000);
    expect(mockSent.ids).toEqual([]);
    expect(useUploadBlock.getState().reason).toMatch(/10 GB of 10 GB/);
    expect(charged()).toEqual(["there"]);
  });

  it("takes the video out of every Motion Photo the worker sent, and looks at each photo once", async () => {
    await lookedAt();
    for (let i = 0; i < 70; i += 1) await put(`motion${i}`);
    for (const id of ["still", "clip"]) await put(id);
    db.exec("UPDATE backup_assets SET status = 'uploaded', remote_file_id = 'f'");
    db.exec("UPDATE backup_assets SET filename = 'clip.mp4' WHERE local_id = 'clip'");
    await window(20_000);
    expect(rows("pair_checked = 0 AND local_id NOT LIKE '%#video'")).toEqual(["clip"]);
    expect(rows("local_id LIKE '%#video' AND status = 'uploaded'")).toHaveLength(70);
    const sent = mockSent.ids.length;
    expect(sent).toBe(70);
    await window(5_000);
    expect(mockSent.ids).toHaveLength(sent);
  });

  it("a failed file is tried again when its album is still chosen", async () => {
    await lookedAt();
    const settings = useBackupSettings.getState().settings;
    useBackupSettings.setState({ settings: { ...settings, filters: { ...settings.filters, albumMode: "include", albumIds: ["7"] } } });
    for (const id of ["in", "out", "gone"]) { await put(id); await setStatus("w1", id, "error", { lastError: "x", incAttempts: true }); }
    mockLibrary.albums = { in: "7", out: "8" };
    await window(5_000);
    expect(mockSent.ids).toEqual(["in"]);
    expect(rows("status = 'error'")).toEqual(["gone", "out"]);
  });

  it("what the worker did before it loaded us comes out of the same few minutes on battery", async () => {
    await lookedAt();
    mockLibrary.photos = photos(20);
    await seedAssets("w1", mockLibrary.photos.map((p) => ({ local_id: p.id, filename: `${p.id}.jpg`, created_at: p.createdAt })));
    mockSent.ms = 100;
    const nativePass = { uploaded: 3, deduped: 0, failed: 0, waited: 0, discovered: 0, ms: 4 * 60_000 - 500 };
    const openedAt = Date.now();
    await window(200_000, { charging: false, nativePass });
    expect(mockSent.ids.length).toBeGreaterThan(0);
    expect(mockSent.ids.length).toBeLessThan(20);
    expect(Math.max(...mockSent.startedAt) - openedAt).toBeLessThan(700);
    // On the charger the pass costs it nothing.
    mockSent.ms = 1;
    await window(20_000, { nativePass });
    expect(mockSent.ids).toHaveLength(20);
  });

  it("on a binary without such a worker a window looks for new photos only, as before", async () => {
    mockWorker.own = false;
    await put("motion1", "status = 'uploaded', remote_file_id = 'f'");
    await put("s", "session_id = 's1', fingerprint = 'fp:file://s'");
    mockStored = { asked: [], refused: {} };
    await window(5_000);
    expect(mockStored.asked).toEqual([]);
    expect(await getScanProgress("w1")).toBeNull();
    expect((await getWatermark("w1"))?.lastFullScanAt).toBe(0);
    expect(rows("pair_checked = 0")).toContain("motion1");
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
