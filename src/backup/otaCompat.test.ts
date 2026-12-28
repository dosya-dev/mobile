/**
 * This bundle on the binary of the release before it (an over-the-air
 * update). The native modules answer only to what that binary had: the
 * background upload functions of Phase 0 on iOS, start/update/stop on
 * Android. An undeclared event throws there when it is subscribed to, so the
 * stand-ins do too.
 */
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => { throw new Error("no database here"); }) }));
const mockStore = new Map<string, string>();
jest.mock("@/lib/keychain", () => ({
  getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItem: jest.fn(async (k: string, v: string) => { mockStore.set(k, v); }),
  deleteItem: jest.fn(async (k: string) => { mockStore.delete(k); }),
}));
const mockTasks = { defined: [] as string[], register: jest.fn(async (..._a: unknown[]) => {}), unregister: jest.fn(async () => {}), handler: null as null | (() => Promise<unknown>) };
jest.mock("expo-task-manager", () => ({
  defineTask: (name: string, fn: () => Promise<unknown>) => { mockTasks.defined.push(name); mockTasks.handler = fn; }, isTaskRegisteredAsync: jest.fn(async () => true),
}));
jest.mock("expo-background-task", () => ({
  registerTaskAsync: (...a: unknown[]) => mockTasks.register(...a), unregisterTaskAsync: () => mockTasks.unregister(), BackgroundTaskResult: { Success: 1, Failed: 2 },
}));
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => ({ remove: jest.fn() })), MediaType: { photo: "photo", video: "video" } }));
jest.mock("expo-battery", () => ({ BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 }, getBatteryStateAsync: jest.fn(async () => 2) }));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "dosm_tok", onBeforeSignOut: (fn: () => Promise<void>) => { mockSignOut.push(fn); return () => {}; }, useAuthStore: { getState: () => ({ hydrateForBackground: async () => "ready" }) } }));
const mockSignOut: (() => Promise<void>)[] = [];
const mockApi = jest.fn(async () => { throw new Error("no server here"); });
jest.mock("./hostApi", () => ({ ...jest.requireActual("./hostApi"), getHostStatus: () => mockApi(), createHostToken: () => mockApi(), revokeHostToken: () => mockApi() }));
const mockRun = jest.fn(async (..._a: unknown[]) => ({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0 }));
jest.mock("./orchestrator", () => ({
  whenRunIdle: async () => {}, isManuallyStopped: () => false, clearManualStop: () => {}, dropUnstartedBackupItems: () => 0, runBackup: (...a: unknown[]) => mockRun(...a),
}));
jest.mock("@/upload/controller", () => ({ drainPump: async () => {}, setBackupPumpDeadline: jest.fn(), closeBackupPumpWindow: jest.fn(), setBackupForegroundSession: jest.fn() }));
jest.mock("./completion", () => ({ whenCompletionsRecorded: async () => {} }));
jest.mock("./telemetry", () => ({ reportWake: async () => {} }));
jest.mock("./reminders", () => ({ syncBackupReminders: async () => {} }));
jest.mock("./transport/backgroundTransport", () => ({
  settleFinishedJobs: async () => ({ uploaded: 0, requeued: 0 }), reconcileQueuedRows: async () => 0, queuedJobCount: async () => 0,
  sweepStagedOrphans: async () => {}, hasUnsettledResults: async () => false,
}));
jest.mock("./policy", () => ({ readPolicyInputs: async () => ({ connected: true, onWifi: true, charging: true, batteryPercent: 90 }), shouldRunBackup: () => ({ ok: true }) }));

const mockEvents: Record<string, (e: unknown) => void> = {};
const mockListen = (declared: string[]) => (event: string, fn: (e: unknown) => void) => {
  if (!declared.includes(event)) throw new Error(`Unsupported event ${event}`);
  mockEvents[event] = fn;
  return { remove() {} };
};
/** Every function the Phase 0 iOS module exports. */
const mockIosPhase0 = {
  stage: async () => ({ staged: [], failed: [] }), enqueue: async () => {}, pending: async () => [], drain: async () => [], drainKeep: async () => [],
  ack: async () => {}, cancel: async () => {}, stagingUsage: async () => ({ bytes: 0, files: 0 }), removeStaged: async () => {}, sweepStaging: async () => {},
  finishRelaunch: jest.fn(async () => {}), relaunchWindowRemainingMs: async () => -1, relaunchWindowOpenedAt: async () => 0,
  addListener: mockListen(["onJobFinished", "onProgress"]),
};
/** Every function the Phase 0 Android module exports. */
const mockAndroidPhase0 = { start: () => false, update: () => {}, stop: () => {}, addListener: mockListen([]) };
const mockBinary = { os: "ios" };
jest.mock("expo-modules-core", () => {
  const actual = jest.requireActual("expo-modules-core");
  const optional = (name: string): unknown => {
    if (mockBinary.os === "ios" && name === "DosyaBackgroundUpload") return mockIosPhase0;
    if (mockBinary.os === "android" && name === "DosyaBackupService") return mockAndroidPhase0;
    return null;
  };
  return new Proxy(actual, { get: (t, key) => (key === "requireOptionalNativeModule" ? optional : t[key]) });
});

/** The bundle as that phone evaluates it, with automatic backup on. */
function boot(os: "ios" | "android") {
  jest.resetModules();
  mockBinary.os = os;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { Platform } = require("react-native") as typeof import("react-native");
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  const settings = require("./settings") as typeof import("./settings");
  settings.useBackupSettings.setState({ settings: { ...settings.DEFAULT_BACKUP_SETTINGS, autoBackup: true }, hydrated: true });
  (require("@/files/workspaceStore") as typeof import("@/files/workspaceStore")).useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
  return {
    background: require("./background") as typeof import("./background"),
    upload: require("../../modules/dosya-background-upload") as typeof import("../../modules/dosya-background-upload"),
    service: require("../../modules/dosya-backup-service") as typeof import("../../modules/dosya-backup-service"),
    settings: settings.useBackupSettings,
  };
  /* eslint-enable @typescript-eslint/no-require-imports */
}

beforeEach(() => {
  mockStore.clear();
  mockTasks.defined.length = 0;
  for (const k of Object.keys(mockEvents)) delete mockEvents[k];
  jest.clearAllMocks();
});

it.each(["ios", "android"] as const)("%s: every new native call has an answer without the native side", async (os) => {
  const { upload, service } = boot(os);
  expect(await upload.scheduleChargeWindowSafe()).toBe(false);
  expect(await upload.scheduleRefreshSafe()).toBe(false);
  expect(upload.chargeWindowRemainingMsSafe()).toBe(-1);
  expect(() => upload.chargeWindowDoneSafe()).not.toThrow();
  expect(await upload.classifyAssetsSafe(["a"])).toBeNull();
  expect(() => { upload.onChargeWindow(() => {})(); upload.onChargeWindowExpiring(() => {})(); }).not.toThrow();
  expect(service.isBackupWorkerAvailable()).toBe(false);
  expect(await service.scheduleWorkerSafe({ requiresCharging: true, requiresUnmetered: true, requiresBatteryNotLow: true, initialDelayMinutes: 15 })).toBe(false);
  expect(await service.armMediaTriggerSafe()).toBe(false);
  expect(service.workerWindowRemainingMsSafe()).toBe(-1);
  expect(() => { service.workerWindowDoneSafe("ok"); service.onWorkerWindow(() => {})(); }).not.toThrow();
  await service.cancelWorkerSafe();
});

it("Android keeps the shared task as its scheduler, and never takes it off", async () => {
  const { background, settings } = boot("android");
  expect(mockTasks.defined).toEqual([background.BACKUP_TASK]);
  await background.registerBackupTask();
  await background.registerBackupTask();
  expect(mockTasks.register).toHaveBeenCalledTimes(2);
  expect(mockTasks.register).toHaveBeenCalledWith(background.BACKUP_TASK, { minimumInterval: 15 });
  expect(mockTasks.unregister).not.toHaveBeenCalled();
  // And the task still backs up when Android runs it.
  expect(await mockTasks.handler!()).toBe(1);
  expect(mockRun).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ window: "worker" }));
  await settings.getState().update({ wifiOnly: false });
  await settings.getState().update({ autoBackup: false });
});

it("iOS asks for no charge window, and its launch pass, job events and shared task work as before", async () => {
  const { background } = boot("ios");
  const dispose = background.startBackgroundUploadEvents();
  expect(Object.keys(mockEvents)).toEqual(["onJobFinished"]);
  await background.registerBackupTask();
  expect(mockTasks.register).toHaveBeenCalledTimes(1);
  await background.runLaunchBackup();
  expect(mockRun).toHaveBeenCalledTimes(1);
  mockEvents.onJobFinished({ jobId: "j", ok: true });
  await background.__settleIdle();
  expect(mockRun).toHaveBeenCalledTimes(2);
  expect(await mockTasks.handler!()).toBe(1);
  expect(mockRun).toHaveBeenLastCalledWith("w1", undefined, expect.objectContaining({ window: "processing" }));
  dispose();
});

it.each(["ios", "android"] as const)("%s: the uploads iOS makes on its own stay off without a word, and the ledger stays where it was", async (os) => {
  const { background, upload } = boot(os);
  /* eslint-disable @typescript-eslint/no-require-imports */
  const host = require("./hostUpload") as typeof import("./hostUpload");
  const ui = require("./ui/systemUploads") as typeof import("./ui/systemUploads");
  const leases = require("./leases") as typeof import("./leases");
  const sqlite = require("expo-sqlite") as { openDatabaseAsync: jest.Mock };
  /* eslint-enable @typescript-eslint/no-require-imports */
  expect(upload.appGroupContainerPathSafe()).toBeNull();
  expect(upload.photosUploadExtensionAvailableSafe()).toBe(false);
  expect(await upload.setPhotosUploadExtensionEnabledSafe(true)).not.toBe(true);
  expect(await upload.writeHostCredentialsSafe({ token: "t", workspaceId: "w1", baseUrl: "https://api.dosya.dev", maxBytes: 1, wifiOnly: true, folderPath: null })).toBe(false);
  expect(await host.syncHostUpload()).toBe("unavailable");
  expect(await host.readHostUploadState()).toBeNull();
  expect(await ui.readSystemUploads()).toEqual(ui.NO_SYSTEM_UPLOADS);
  mockSignOut.length = 0;
  const dispose = background.startAutoBackupTriggers();
  expect(mockSignOut).toHaveLength(1);
  await mockSignOut[0]();
  dispose();
  expect(mockApi).not.toHaveBeenCalled();
  // One file, by its old name in its old place, and no lease on any row.
  sqlite.openDatabaseAsync.mockResolvedValueOnce({ execAsync: async () => {}, getAllAsync: async () => { throw new Error("nothing to read"); }, runAsync: async () => { throw new Error("nothing to write"); } });
  expect([...await leases.claimForApp("w1", ["a", "b"], 1)]).toEqual(["a", "b"]);
  await leases.releaseForApp("w1", ["a", "b"]);
  expect(sqlite.openDatabaseAsync.mock.calls.filter((c) => c.length > 1)).toEqual([]);
});
