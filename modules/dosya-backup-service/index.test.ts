let mockNative: Record<string, unknown> | null = null;
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: jest.fn(() => mockNative) }));
import { Platform } from "react-native";
import {
  scheduleWorkerSafe, cancelWorkerSafe, armMediaTriggerSafe, workerWindowRemainingMsSafe, workerWindowDoneSafe, onWorkerWindow,
  isBackupWorkerAvailable, backupServiceNative, isPluggedInSafe, WORKER_NAME,
  buildWorkerConfig, clearWorkerConfigSafe, isWorkerConfigSupported, readNativePass, setWorkerConfigSafe, workerSessionStateSafe,
  workerConfigPresentSafe, type WorkerConfigInput,
} from "./index";
import { ledgerHandoffSafe } from "./ledgerHandoff";

const os = Platform.OS;
const setOS = (v: string) => { (Platform as unknown as { OS: string }).OS = v; };
const opts = { requiresCharging: true, requiresUnmetered: true, requiresBatteryNotLow: true, initialDelayMinutes: 60 };

const remove = jest.fn();
/** A binary built with this bundle. */
function newBinary() {
  return {
    scheduleWorker: jest.fn(async () => true),
    cancelWorker: jest.fn(async () => undefined),
    armMediaTrigger: jest.fn(async () => true),
    workerWindowRemainingMs: jest.fn(() => 500_000),
    workerWindowDone: jest.fn(),
    addListener: jest.fn(() => ({ remove })),
  };
}

beforeEach(() => { setOS("android"); mockNative = null; remove.mockClear(); });
afterAll(() => setOS(os));

async function expectNoWorker(): Promise<void> {
  expect(isBackupWorkerAvailable()).toBe(false);
  await expect(scheduleWorkerSafe(opts)).resolves.toBe(false);
  await expect(cancelWorkerSafe()).resolves.toBeUndefined();
  await expect(armMediaTriggerSafe()).resolves.toBe(false);
  expect(workerWindowRemainingMsSafe()).toBe(-1);
  expect(() => workerWindowDoneSafe("ok")).not.toThrow();
  expect(() => onWorkerWindow(() => {})()).not.toThrow();
}

describe("isPluggedInSafe", () => {
  it("is the native answer, and null where nothing can say", () => {
    expect(isPluggedInSafe()).toBeNull();
    mockNative = newBinary();
    expect(isPluggedInSafe()).toBeNull();
    mockNative = { ...newBinary(), isPluggedIn: () => false };
    expect(isPluggedInSafe()).toBe(false);
    mockNative = { ...newBinary(), isPluggedIn: () => { throw new Error("no context"); } };
    expect(isPluggedInSafe()).toBeNull();
  });
});

describe("dosya-backup-service worker", () => {
  it("forwards every call on a binary that has the worker", async () => {
    const n = newBinary();
    mockNative = n;
    expect(WORKER_NAME).toBe("dosya-backup-worker");
    expect(isBackupWorkerAvailable()).toBe(true);
    await expect(scheduleWorkerSafe(opts)).resolves.toBe(true);
    expect(n.scheduleWorker).toHaveBeenCalledWith(opts);
    await cancelWorkerSafe();
    expect(n.cancelWorker).toHaveBeenCalledTimes(1);
    await expect(armMediaTriggerSafe()).resolves.toBe(true);
    expect(workerWindowRemainingMsSafe()).toBe(500_000);
    workerWindowDoneSafe("retry");
    expect(n.workerWindowDone).toHaveBeenCalledWith("retry");
    const fn = jest.fn();
    const off = onWorkerWindow(fn);
    expect(n.addListener).toHaveBeenCalledWith("onWorkerWindow", fn);
    off();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("reports no worker on a binary with only the foreground service, and never subscribes there", async () => {
    const addListener = jest.fn();
    mockNative = { start: jest.fn(), update: jest.fn(), stop: jest.fn(), addListener };
    await expectNoWorker();
    expect(addListener).not.toHaveBeenCalled();
  });

  it("reports no worker without the module, and on iOS even when one of that name exists", async () => {
    await expectNoWorker();
    mockNative = newBinary();
    setOS("ios");
    expect(backupServiceNative()).toBeNull();
    await expectNoWorker();
  });

  it("a failing native call reads as no worker rather than throwing", async () => {
    const boom = () => { throw new Error("x"); };
    mockNative = { scheduleWorker: boom, cancelWorker: boom, armMediaTrigger: boom, workerWindowRemainingMs: boom, workerWindowDone: boom, addListener: boom };
    await expect(scheduleWorkerSafe(opts)).resolves.toBe(false);
    await expect(cancelWorkerSafe()).resolves.toBeUndefined();
    await expect(armMediaTriggerSafe()).resolves.toBe(false);
    expect(workerWindowRemainingMsSafe()).toBe(-1);
    expect(() => workerWindowDoneSafe("ok")).not.toThrow();
    expect(() => onWorkerWindow(() => {})()).not.toThrow();
  });
});

const input: WorkerConfigInput = {
  apiBaseUrl: "https://api.example.test/", destinations: [{ id: "w1", name: "Personal" }], deviceFolderName: "Pixel 9 a1b2c3",
  ledgerPath: "/data/user/0/app/files/SQLite/backup.db",
  filters: { mediaTypes: ["photo", "video"], albumMode: "all", albumIds: ["7"], dateFloor: null, maxBytes: null },
  session: { access: "dosm_a", refresh: "dosr_a" }, userId: "u1", deviceId: "dev1", wifiOnly: true, chargingOnly: false, minBatteryPercent: 20,
};

describe("buildWorkerConfig", () => {
  it("has everything a run without JS needs, with a session of its own", () => {
    expect(buildWorkerConfig(input)).toEqual({
      v: 1, apiBaseUrl: "https://api.example.test", workspaceId: "w1", workspaceName: "Personal", deviceFolderName: "Pixel 9 a1b2c3",
      ledgerPath: "/data/user/0/app/files/SQLite/backup.db",
      filters: { mediaTypes: ["photo", "video"], albumIds: null, dateFloor: null, maxBytes: null },
      session: { access: "dosm_a", refresh: "dosr_a" }, userId: "u1", deviceId: "dev1",
      requiresUnmetered: true, requiresCharging: false, minBatteryPercent: 20,
    });
  });

  it("says nothing about the session when there is no new one", () => {
    expect(buildWorkerConfig({ ...input, session: null })).toEqual({ ...buildWorkerConfig(input), session: null });
  });

  it("names the albums only when the user chose some; none chosen is none", () => {
    const albums = (albumIds: string[]) => buildWorkerConfig({ ...input, filters: { ...input.filters, albumMode: "include", albumIds } })?.filters.albumIds;
    expect(albums(["7", "9"])).toEqual(["7", "9"]);
    expect(albums([])).toEqual([]);
  });

  it.each<[string, Partial<WorkerConfigInput>]>([
    ["two workspaces", { destinations: [{ id: "w1", name: "A" }, { id: "w2", name: "B" }] }],
    ["no workspace", { destinations: [] }],
    ["nobody signed in", { userId: null }],
    ["no ledger path", { ledgerPath: null }],
    ["no server", { apiBaseUrl: "" }],
    ["no folder name", { deviceFolderName: "" }],
    ["no media type", { filters: { ...input.filters, mediaTypes: [] } }],
  ])("leaves the run to JS with %s", (_what, patch) => {
    expect(buildWorkerConfig({ ...input, ...patch })).toBeNull();
  });
});

describe("the worker's config and session", () => {
  const config = buildWorkerConfig(input)!;
  const withConfig = () => ({
    ...newBinary(), setWorkerConfig: jest.fn(async () => undefined), clearWorkerConfig: jest.fn(async () => undefined),
    workerConfigPresent: jest.fn(() => true), ledgerHandoff: jest.fn(async () => undefined),
    workerSessionState: jest.fn(async (): Promise<unknown> => ({ present: true, endedAt: null })),
  });
  const expectNone = async () => {
    expect(isWorkerConfigSupported()).toBe(false);
    await expect(setWorkerConfigSafe(config)).resolves.toBe(false);
    await expect(clearWorkerConfigSafe()).resolves.toBe(true);
    expect(workerConfigPresentSafe()).toBe(false);
    await expect(workerSessionStateSafe()).resolves.toBeNull();
    await expect(ledgerHandoffSafe()).resolves.toBe(false);
  };

  it("are passed on by a binary that knows them", async () => {
    const n = withConfig();
    mockNative = n;
    expect(isWorkerConfigSupported()).toBe(true);
    await expect(setWorkerConfigSafe(config)).resolves.toBe(true);
    expect(JSON.parse((n.setWorkerConfig.mock.calls as unknown[][])[0][0] as string)).toEqual(config);
    expect(workerConfigPresentSafe()).toBe(true);
    await expect(clearWorkerConfigSafe()).resolves.toBe(true);
    expect(n.clearWorkerConfig).toHaveBeenCalledTimes(1);
    await expect(ledgerHandoffSafe()).resolves.toBe(true);
  });

  it("are nothing on a binary with the worker of before, without the module, and on iOS", async () => {
    mockNative = newBinary();
    await expectNone();
    mockNative = null;
    await expectNone();
    mockNative = withConfig();
    setOS("ios");
    await expectNone();
  });

  it.each(["ledgerHandoff", "workerSessionState", "clearWorkerConfig"])("no config is stored on a binary without %s", async (missing) => {
    const n = { ...withConfig(), [missing]: undefined };
    mockNative = n;
    await expect(setWorkerConfigSafe(config)).resolves.toBe(false);
    expect(n.setWorkerConfig).not.toHaveBeenCalled();
  });

  it("a failing call says so and does not throw", async () => {
    const boom = () => { throw new Error("x"); };
    mockNative = { ...newBinary(), setWorkerConfig: boom, clearWorkerConfig: boom, workerConfigPresent: boom, workerSessionState: boom, ledgerHandoff: boom };
    await expect(setWorkerConfigSafe(config)).resolves.toBe(false);
    await expect(clearWorkerConfigSafe()).resolves.toBe(false);
    expect(workerConfigPresentSafe()).toBe(false);
    await expect(workerSessionStateSafe()).resolves.toBeNull();
    await expect(ledgerHandoffSafe()).resolves.toBe(false);
  });

  it("whether the session is still there, and when it ended", async () => {
    const n = withConfig();
    mockNative = n;
    await expect(workerSessionStateSafe()).resolves.toEqual({ present: true, endedAt: null });
    n.workerSessionState.mockResolvedValueOnce({ present: false, endedAt: 7 });
    await expect(workerSessionStateSafe()).resolves.toEqual({ present: false, endedAt: 7 });
    for (const bad of [null, undefined, {}, "x"]) {
      n.workerSessionState.mockResolvedValueOnce(bad);
      await expect(workerSessionStateSafe()).resolves.toBeNull();
    }
  });
});

describe("readNativePass", () => {
  it("reads the counts, and nothing where there was no pass", () => {
    const pass = { uploaded: 3, deduped: 1, failed: 0, waited: 2, discovered: 4, ms: 1500 };
    expect(readNativePass({ nativePass: pass })).toEqual(pass);
    expect(readNativePass({})).toBeNull();
    expect(readNativePass({ nativePass: { uploaded: -1, ms: 1.5, failed: "x" } as never })).toEqual({ uploaded: 0, deduped: 0, failed: 0, waited: 0, discovered: 0, ms: 1 });
  });
});
