let mockNative: Record<string, unknown> | null = null;
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: jest.fn(() => mockNative) }));
import { Platform } from "react-native";
import {
  scheduleWorkerSafe, cancelWorkerSafe, armMediaTriggerSafe, workerWindowRemainingMsSafe, workerWindowDoneSafe, onWorkerWindow,
  isBackupWorkerAvailable, backupServiceNative, isPluggedInSafe, WORKER_NAME,
} from "./index";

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
