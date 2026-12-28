const mockNative: Record<string, unknown> = { stagingUsage: jest.fn(async () => ({ bytes: 0, files: 0 })) };
let mockPresent = true;
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: jest.fn(() => (mockPresent ? mockNative : null)) }));
import { Platform } from "react-native";
import {
  backgroundUploadNative, STAGING_MAX_BYTES, STAGING_MAX_FILES, VIDEO_SLOT_MAX_FILES, VIDEO_SLOT_MAX_BYTES,
  stageAssets, readFinishedJobs, ackFinishedJobs, relaunchWindowOpenedAtMs,
  scheduleChargeWindowSafe, scheduleRefreshSafe, chargeWindowRemainingMsSafe, chargeWindowDoneSafe, onChargeWindow, onChargeWindowExpiring,
  classifyAssetsSafe, CLASSIFY_BATCH_SIZE, CHARGE_TASK_ID, REFRESH_TASK_ID, type BackgroundUploadNative,
  appGroupContainerPathSafe, photosUploadExtensionAvailableSafe, setPhotosUploadExtensionEnabledSafe, writeHostCredentialsSafe,
  clearHostCredentialsSafe, photosUploadExtensionStateSafe, photosUploadExtensionStaysOnWifiSafe, withLedgerAwake, LEDGER_WORK_MAX_ASKS, type HostCredentials,
} from "./index";

describe("backgroundUploadNative", () => {
  const os = Platform.OS;
  afterEach(() => { (Platform as unknown as { OS: string }).OS = os; mockPresent = true; });
  it("hands back the native module on iOS", () => {
    (Platform as unknown as { OS: string }).OS = "ios";
    expect(backgroundUploadNative()).toBe(mockNative);
  });
  it("is null on Android even when a module of that name exists", () => {
    (Platform as unknown as { OS: string }).OS = "android";
    expect(backgroundUploadNative()).toBeNull();
  });
  it("is null when the native module is absent", () => {
    (Platform as unknown as { OS: string }).OS = "ios"; mockPresent = false;
    expect(backgroundUploadNative()).toBeNull();
  });
  it("publishes the staging budget the orchestrator sizes batches with", () => {
    expect(STAGING_MAX_BYTES).toBe(500 * 1024 * 1024);
    expect(STAGING_MAX_FILES).toBe(200);
  });
  it("gives the video slot six files under the unchanged byte cap", () => {
    expect(VIDEO_SLOT_MAX_FILES).toBe(6);
    expect(VIDEO_SLOT_MAX_BYTES).toBe(2 * 1024 * 1024 * 1024);
  });
});

/** A binary that has only what shipped before this bundle. */
function oldBinary(): BackgroundUploadNative & { stage: jest.Mock; drain: jest.Mock } {
  return {
    stage: jest.fn(async () => ({ staged: [], failed: [] })),
    enqueue: jest.fn(async () => {}),
    pending: jest.fn(async () => []),
    drain: jest.fn(async () => [{ jobId: "j1", ok: true, httpStatus: 200 }]),
    cancel: jest.fn(async () => {}),
    stagingUsage: jest.fn(async () => ({ bytes: 0, files: 0 })),
    removeStaged: jest.fn(async () => {}),
    addListener: jest.fn(() => ({ remove() {} })),
  } as unknown as BackgroundUploadNative & { stage: jest.Mock; drain: jest.Mock };
}

/** A binary built with this bundle. */
function newBinary() {
  const n = oldBinary() as BackgroundUploadNative & { stage: jest.Mock; drain: jest.Mock; drainKeep: jest.Mock; ack: jest.Mock; relaunchWindowOpenedAt: jest.Mock };
  n.drainKeep = jest.fn(async () => [{ jobId: "j2", ok: false, httpStatus: 403, error: "HTTP 403" }]);
  n.ack = jest.fn(async () => {});
  n.relaunchWindowOpenedAt = jest.fn(async () => 1_700_000_000_000);
  return n;
}

describe("stageAssets", () => {
  const assets = [{ localId: "a", kind: "original" as const }];

  it("calls stage with one argument when no option is set, exactly as before", async () => {
    const n = oldBinary();
    await stageAssets(n, assets);
    await stageAssets(n, assets, {});
    await stageAssets(n, assets, { deadlineMs: undefined, allowNetwork: undefined });
    for (const call of n.stage.mock.calls) expect(call).toEqual([assets]);
  });

  it("passes the deadline and the network switch through when given", async () => {
    const n = newBinary();
    await stageAssets(n, assets, { deadlineMs: 1_700_000_020_000, allowNetwork: false });
    expect(n.stage).toHaveBeenCalledWith(assets, { deadlineMs: 1_700_000_020_000, allowNetwork: false });
  });

  it("drops a deadline that is not a finite number", async () => {
    const n = newBinary();
    await stageAssets(n, assets, { deadlineMs: Infinity, allowNetwork: true });
    expect(n.stage).toHaveBeenCalledWith(assets, { allowNetwork: true });
  });
});

describe("readFinishedJobs / ackFinishedJobs", () => {
  it("uses drainKeep and ack on a binary that has them", async () => {
    const n = newBinary();
    const out = await readFinishedJobs(n);
    expect(out).toEqual({ results: [{ jobId: "j2", ok: false, httpStatus: 403, error: "HTTP 403" }], removed: false });
    expect(n.drain).not.toHaveBeenCalled();
    await ackFinishedJobs(n, ["j2"]);
    expect(n.ack).toHaveBeenCalledWith(["j2"]);
  });

  it("falls back to the destructive drain on an older binary, and ack is then a no-op", async () => {
    const n = oldBinary();
    const out = await readFinishedJobs(n);
    expect(out).toEqual({ results: [{ jobId: "j1", ok: true, httpStatus: 200 }], removed: true });
    await expect(ackFinishedJobs(n, ["j1"])).resolves.toBeUndefined();
  });

  it("does not call ack for an empty list", async () => {
    const n = newBinary();
    await ackFinishedJobs(n, []);
    expect(n.ack).not.toHaveBeenCalled();
  });
});

describe("relaunchWindowOpenedAtMs", () => {
  it("reads the window's opening time from a binary that reports it", async () => {
    await expect(relaunchWindowOpenedAtMs(newBinary())).resolves.toBe(1_700_000_000_000);
  });
  it("is 0 on an older binary and when no window is open", async () => {
    await expect(relaunchWindowOpenedAtMs(oldBinary())).resolves.toBe(0);
    const n = newBinary();
    n.relaunchWindowOpenedAt.mockResolvedValueOnce(0);
    await expect(relaunchWindowOpenedAtMs(n)).resolves.toBe(0);
    n.relaunchWindowOpenedAt.mockResolvedValueOnce(-1);
    await expect(relaunchWindowOpenedAtMs(n)).resolves.toBe(0);
  });
});

describe("charge and refresh windows", () => {
  const os = Platform.OS;
  const setOS = (v: string) => { (Platform as unknown as { OS: string }).OS = v; };
  const base = { ...mockNative };
  beforeEach(() => setOS("ios"));
  afterEach(() => {
    setOS(os);
    mockPresent = true;
    for (const k of Object.keys(mockNative)) if (!(k in base)) delete mockNative[k];
  });
  const throwing = () => jest.fn(() => { throw new Error("x"); });

  it("names the identifiers the app config has to permit", () => {
    expect([CHARGE_TASK_ID, REFRESH_TASK_ID]).toEqual(["dev.dosya.backup.charge", "dev.dosya.backup.refresh"]);
  });

  it("reports no window on a binary without the functions, without the module, and on Android", async () => {
    const addListener = jest.fn();
    mockNative.addListener = addListener;
    const none = async () => {
      await expect(scheduleChargeWindowSafe()).resolves.toBe(false);
      await expect(scheduleRefreshSafe()).resolves.toBe(false);
      expect(chargeWindowRemainingMsSafe()).toBe(-1);
      expect(() => chargeWindowDoneSafe()).not.toThrow();
      expect(() => onChargeWindow(() => {})()).not.toThrow();
      expect(() => onChargeWindowExpiring(() => {})()).not.toThrow();
      await expect(classifyAssetsSafe(["a"])).resolves.toBeNull();
    };
    await none();
    mockPresent = false;
    await none();
    mockPresent = true;
    setOS("android");
    await none();
    expect(addListener).not.toHaveBeenCalled();
  });

  it("passes the native answers on, and a refusal or a failure is false", async () => {
    mockNative.scheduleChargeWindow = jest.fn(async () => true);
    mockNative.scheduleRefresh = jest.fn(async () => false);
    mockNative.chargeWindowRemainingMs = jest.fn(() => 61_000);
    const done = mockNative.chargeWindowDone = jest.fn();
    await expect(scheduleChargeWindowSafe()).resolves.toBe(true);
    await expect(scheduleRefreshSafe()).resolves.toBe(false);
    expect(chargeWindowRemainingMsSafe()).toBe(61_000);
    chargeWindowDoneSafe();
    expect(done).toHaveBeenCalledTimes(1);

    mockNative.scheduleChargeWindow = jest.fn(async () => { throw new Error("refused"); });
    mockNative.chargeWindowRemainingMs = throwing();
    mockNative.chargeWindowDone = throwing();
    await expect(scheduleChargeWindowSafe()).resolves.toBe(false);
    expect(chargeWindowRemainingMsSafe()).toBe(-1);
    expect(() => chargeWindowDoneSafe()).not.toThrow();
  });

  it("subscribes to both events and hands back a disposer", () => {
    const remove = jest.fn();
    const addListener = mockNative.addListener = jest.fn((_event: string, _fn: unknown) => ({ remove }));
    mockNative.chargeWindowDone = jest.fn();
    const onOpen = jest.fn();
    const onExpiring = jest.fn();
    const off = [onChargeWindow(onOpen), onChargeWindowExpiring(onExpiring)];
    expect(addListener.mock.calls).toEqual([["onChargeWindow", onOpen], ["onChargeWindowExpiring", onExpiring]]);
    for (const f of off) f();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("classifies in batches, and keeps what was answered when a later batch fails", async () => {
    const ids = Array.from({ length: CLASSIFY_BATCH_SIZE + 1 }, (_, i) => `a${i}`);
    const classify = jest.fn(async (batch: string[]) => batch.map((localId) => ({ localId, local: true })));
    mockNative.classify = classify;
    await expect(classifyAssetsSafe(ids)).resolves.toHaveLength(ids.length);
    expect(classify.mock.calls.map(([b]) => b.length)).toEqual([CLASSIFY_BATCH_SIZE, 1]);
    await expect(classifyAssetsSafe([])).resolves.toEqual([]);

    classify.mockResolvedValueOnce([{ localId: "a0", local: false }]).mockRejectedValueOnce(new Error("x"));
    await expect(classifyAssetsSafe(ids)).resolves.toEqual([{ localId: "a0", local: false }]);
    classify.mockRejectedValueOnce(new Error("x"));
    await expect(classifyAssetsSafe(ids)).resolves.toBeNull();
  });
});

describe("the photo library's upload extension", () => {
  const os = Platform.OS;
  const names = ["appGroupContainerPath", "photosUploadExtensionAvailable", "setPhotosUploadExtensionEnabled", "writeHostCredentials", "clearHostCredentials", "photosUploadExtensionState"];
  const credentials: HostCredentials = { token: "t", workspaceId: "w1", baseUrl: "https://api.dosya.dev", maxBytes: 1, wifiOnly: true, folderPath: null };
  beforeEach(() => { (Platform as unknown as { OS: string }).OS = "ios"; });
  afterEach(() => { (Platform as unknown as { OS: string }).OS = os; for (const n of names) delete mockNative[n]; });

  it("an older binary has no container and no extension, and nothing throws", async () => {
    expect(appGroupContainerPathSafe()).toBeNull();
    expect(photosUploadExtensionAvailableSafe()).toBe(false);
    expect(await setPhotosUploadExtensionEnabledSafe(true)).toBeNull();
    expect(await writeHostCredentialsSafe(credentials)).toBe(false);
    expect(await clearHostCredentialsSafe()).toBe(true);
    expect(await photosUploadExtensionStateSafe()).toBeNull();
  });

  it("Android has none of it, whatever the module says", async () => {
    mockNative.appGroupContainerPath = () => "/group";
    mockNative.photosUploadExtensionAvailable = () => true;
    (Platform as unknown as { OS: string }).OS = "android";
    expect(appGroupContainerPathSafe()).toBeNull();
    expect(photosUploadExtensionAvailableSafe()).toBe(false);
  });

  it("answers with a plain path", () => {
    for (const [given, want] of [["/private/g/", "/private/g"], ["file:///private/g", "/private/g"], ["", null], [null, null], ["relative", null]] as const) {
      mockNative.appGroupContainerPath = () => given;
      expect(appGroupContainerPathSafe()).toBe(want);
    }
  });

  it("switches the extension, handing over the options only when set", async () => {
    const set = jest.fn(async (on: boolean) => on);
    mockNative.setPhotosUploadExtensionEnabled = set;
    expect(await setPhotosUploadExtensionEnabledSafe(true, { preventsExpensiveNetworkAccess: false })).toBe(true);
    expect(set).toHaveBeenLastCalledWith(true, { preventsExpensiveNetworkAccess: false });
    expect(await setPhotosUploadExtensionEnabledSafe(false)).toBe(false);
    expect(set.mock.calls[1]).toEqual([false]);
  });

  it("passes the credentials through, and reports what it could not do", async () => {
    mockNative.writeHostCredentials = jest.fn(async () => {});
    expect(await writeHostCredentialsSafe(credentials)).toBe(true);
    expect(mockNative.writeHostCredentials).toHaveBeenCalledWith(credentials);
    const fail = async () => { throw new Error("no access"); };
    for (const n of names) mockNative[n] = fail;
    expect(await writeHostCredentialsSafe(credentials)).toBe(false);
    expect(await clearHostCredentialsSafe()).toBe(false);
    expect(await setPhotosUploadExtensionEnabledSafe(true)).toBeNull();
    expect(await photosUploadExtensionStateSafe()).toBeNull();
  });

  it("reads the state, with null for what the binary leaves out", async () => {
    mockNative.photosUploadExtensionState = () => ({ enabled: true });
    expect(await photosUploadExtensionStateSafe()).toEqual({ enabled: true, lastRunAt: null, jobLimit: null, queued: null, completed24h: null });
  });
});

describe("the shared ledger and a suspended app", () => {
  const os = Platform.OS;
  const names = ["beginLedgerWork", "endLedgerWork", "photosUploadExtensionStaysOnWifi"];
  beforeEach(() => { (Platform as unknown as { OS: string }).OS = "ios"; });
  afterEach(() => {
    (Platform as unknown as { OS: string }).OS = os;
    for (const n of names) delete mockNative[n];
    jest.useRealTimers();
  });

  it("runs a statement at once on a binary without the functions", async () => {
    expect(await withLedgerAwake(async () => 7)).toBe(7);
    expect(photosUploadExtensionStaysOnWifiSafe()).toBe(false);
  });

  it("holds the app awake around the statement, and lets go when it fails too", async () => {
    const order: string[] = [];
    mockNative.beginLedgerWork = () => { order.push("begin"); return true; };
    mockNative.endLedgerWork = () => { order.push("end"); };
    await withLedgerAwake(async () => { order.push("run"); });
    await expect(withLedgerAwake(async () => { throw new Error("locked"); })).rejects.toThrow("locked");
    expect(order).toEqual(["begin", "run", "end", "begin", "end"]);
  });

  it("waits while iOS is about to suspend the app, and not for good", async () => {
    jest.useFakeTimers();
    let open = false;
    const begin = jest.fn(() => open);
    const end = jest.fn();
    Object.assign(mockNative, { beginLedgerWork: begin, endLedgerWork: end });
    const run = jest.fn(async () => "done");
    const waited = withLedgerAwake(run);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(run).not.toHaveBeenCalled();
    open = true;
    await jest.advanceTimersByTimeAsync(1_000);
    expect(await waited).toBe("done");
    expect(end).toHaveBeenCalledTimes(1);

    open = false;
    begin.mockClear();
    const forced = withLedgerAwake(run);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await forced).toBe("done");
    expect(begin).toHaveBeenCalledTimes(LEDGER_WORK_MAX_ASKS);
    expect(end).toHaveBeenCalledTimes(1); // nothing was held
  });

  it("knows whether iOS keeps these uploads to Wi-Fi", () => {
    mockNative.photosUploadExtensionStaysOnWifi = () => true;
    expect(photosUploadExtensionStaysOnWifiSafe()).toBe(true);
    mockNative.photosUploadExtensionStaysOnWifi = () => { throw new Error("x"); };
    expect(photosUploadExtensionStaysOnWifiSafe()).toBe(false);
  });
});
