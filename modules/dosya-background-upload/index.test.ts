const mockNative = { stagingUsage: jest.fn(async () => ({ bytes: 0, files: 0 })) };
let mockPresent = true;
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: jest.fn(() => (mockPresent ? mockNative : null)) }));
import { Platform } from "react-native";
import {
  backgroundUploadNative, STAGING_MAX_BYTES, STAGING_MAX_FILES, VIDEO_SLOT_MAX_FILES, VIDEO_SLOT_MAX_BYTES,
  stageAssets, readFinishedJobs, ackFinishedJobs, relaunchWindowOpenedAtMs, type BackgroundUploadNative,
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
