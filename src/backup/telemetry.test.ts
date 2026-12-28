const mockRecordRun = jest.fn(async (..._a: unknown[]) => {});
const mockAlone = jest.fn(async (): Promise<unknown> => null);
jest.mock("./history", () => ({ recordBackupRun: (...a: unknown[]) => mockRecordRun(...a), nativeRunsSinceWindow: () => mockAlone() }));
const mockApiRequest = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ ok: true }));
jest.mock("@/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) { super(message); this.status = status; }
  }
  return { apiRequest: (...a: unknown[]) => mockApiRequest(...a), ApiError };
});

const mockChainInput = jest.fn(async (): Promise<unknown> => null);
jest.mock("./extensionStats", () => ({ readChainRetirementInput: () => mockChainInput() }));

import { Platform } from "react-native";
import { ApiError } from "@/api";
import { useAnalyticsConsent } from "@/analytics/analytics";
import { reportWake, telemetryRemoteAllowed, telemetryWord, TELEMETRY_PATH, TELEMETRY_DISABLED_MS, __resetTelemetry } from "./telemetry";

let now = 1_700_000_000_000;

beforeEach(() => {
  jest.clearAllMocks();
  now = 1_700_000_000_000;
  __resetTelemetry(() => now);
  useAnalyticsConsent.setState({ consent: "granted", hydrated: true });
  mockApiRequest.mockResolvedValue({ ok: true });
});

describe("reportWake", () => {
  it("writes the wake to the run history as counts, with the platform and the window", async () => {
    await reportWake({ windowKind: "relaunch", windowMs: 25_000, settled: 3, planned: 10, queued: 8, stagingMs: 4_200, outcome: "ran" });
    expect(mockRecordRun).toHaveBeenCalledWith(expect.objectContaining({
      platform: Platform.OS, window_kind: "relaunch", window_ms: 25_000, settled: 3, planned: 10, queued: 8, staging_ms: 4_200, outcome: "ran",
      uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: Math.floor(now / 1000),
    }));
  });

  it("sends the same counts to dosya's servers when usage data is shared", async () => {
    await reportWake({ windowKind: "worker", windowMs: 240_000, queued: 2, outcome: "deadline" });
    expect(mockApiRequest).toHaveBeenCalledWith(TELEMETRY_PATH, expect.objectContaining({
      method: "POST",
      body: expect.objectContaining({ platform: Platform.OS, window_kind: "worker", window_ms: 240_000, queued: 2, outcome: "deadline" }),
    }));
    // Counts only: never a file name, an id or an account.
    const body = (mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body;
    expect(Object.keys(body).sort()).toEqual(["app_build", "at", "outcome", "planned", "platform", "queued", "settled", "staging_ms", "window_kind", "window_ms"]);
  });

  it("sends whole numbers and single words only: nothing to say is 0, a hyphenated outcome is one word", async () => {
    await reportWake({ windowKind: "relaunch", windowMs: null, settled: undefined, queued: 2.7, outcome: "skipped-locked" });
    const body = (mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({ window_ms: 0, settled: 0, planned: 0, queued: 2, staging_ms: 0, outcome: "skipped_locked", window_kind: "relaunch" });
    expect(typeof body.app_build).toBe("number");
    expect(Number.isInteger(body.app_build)).toBe(true);
    for (const w of ["skipped-locked", "Deadline", "ran!", "-x-"]) expect(telemetryWord(w)).toMatch(/^[a-z][a-z0-9_]{0,31}$/);
  });

  it("tells of a day of the photo library's own uploads, at the time given, and keeps a day without a run out of the history", async () => {
    await reportWake({ windowKind: "extension", settled: 12, queued: 40, outcome: "ran", at: 1_699_999_000 });
    expect(mockRecordRun).toHaveBeenCalledWith(expect.objectContaining({ window_kind: "extension", settled: 12, queued: 40, at: 1_699_999_000 }));
    expect((mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body).toMatchObject({ window_kind: "extension", at: 1_699_999_000 });
    await reportWake({ windowKind: "extension", outcome: "idle", history: false });
    expect(mockRecordRun).toHaveBeenCalledTimes(1);
    expect(mockApiRequest).toHaveBeenCalledTimes(2);
  });

  it("sends the extension's day with its week beside the app's, and nothing else does", async () => {
    const input = {
      retireOnExtension: true, extensionEnabled: true, extensionCompletedLast7d: 90, chainCompletedLast7d: 10,
      pendingUnderHostLimit: 3, pendingOverHostLimit: 0, iosMajorMinor: "26.1",
    };
    const body = (n: number): Record<string, unknown> => (mockApiRequest.mock.calls[n][1] as { body: Record<string, unknown> }).body;
    mockChainInput.mockResolvedValueOnce(input);
    await reportWake({ windowKind: "extension", settled: 12, outcome: "ran" });
    expect(body(0)).toMatchObject({ window_kind: "extension", settled: 12, chain_retired: true, extension_7d: 90, chain_7d: 10 });
    mockChainInput.mockResolvedValueOnce({ ...input, retireOnExtension: false });
    await reportWake({ windowKind: "extension", outcome: "ran" });
    expect(body(1)).toMatchObject({ chain_retired: false, extension_7d: 90, chain_7d: 10 });
    mockChainInput.mockRejectedValueOnce(new Error("locked"));
    await reportWake({ windowKind: "extension", outcome: "ran" });
    expect(body(2)).not.toHaveProperty("chain_retired");
    mockChainInput.mockClear();
    await reportWake({ windowKind: "relaunch", outcome: "ran" });
    expect(body(3)).not.toHaveProperty("chain_retired");
    expect(mockChainInput).not.toHaveBeenCalled();
  });

  it("names what started an Android worker in the word it sends, not in the history", async () => {
    await reportWake({ windowKind: "worker", outcome: "ran", source: "media" });
    expect((mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body).toMatchObject({ window_kind: "worker", outcome: "ran_media" });
    expect(mockRecordRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ran" }));
    expect(telemetryWord("skipped-no-workspace_periodic")).toMatch(/periodic$/);
  });

  it("sends what Android's worker did by itself apart from the window's own counts, and keeps it out of the history", async () => {
    await reportWake({ windowKind: "worker", settled: 1, outcome: "ran", nativePass: { uploaded: 12, deduped: 3, failed: 1, waited: 2, discovered: 15, ms: 61_000.4 } });
    const body = (mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({ settled: 1, native_pass: { uploaded: 12, deduped: 3, failed: 1, waited: 2, discovered: 15, ms: 61_000 } });
    expect(mockRecordRun.mock.calls[0][0]).toMatchObject({ settled: 1, uploaded: 0 });
    await reportWake({ windowKind: "worker", outcome: "ran", nativePass: null });
    expect((mockApiRequest.mock.calls[1][1] as { body: Record<string, unknown> }).body).not.toHaveProperty("native_pass");
  });

  it("tells of the worker's runs that loaded no JS with the next window, which is the first to be able to", async () => {
    const body = (n: number) => (mockApiRequest.mock.calls[n][1] as { body: Record<string, unknown> }).body;
    // Its rows hold the pass before this window as well.
    mockAlone.mockResolvedValueOnce({ uploaded: 400, deduped: 20, failed: 2, ms: 3_000_000 });
    await reportWake({ windowKind: "worker", outcome: "ran", nativePass: { uploaded: 12, deduped: 3, failed: 1, waited: 2, discovered: 15, ms: 61_000 } });
    expect(body(0).native_pass).toEqual({ uploaded: 400, deduped: 20, failed: 2, waited: 2, discovered: 15, ms: 3_000_000 });
    // A window without a pass of its own, after some; never more than the server takes.
    mockAlone.mockResolvedValueOnce({ uploaded: 1, deduped: 0, failed: 0, ms: 9e9 });
    await reportWake({ windowKind: "worker", outcome: "ran" });
    expect(body(1).native_pass).toEqual({ uploaded: 1, deduped: 0, failed: 0, waited: 0, discovered: 0, ms: 86_400_000 });
    mockAlone.mockRejectedValueOnce(new Error("disk"));
    await reportWake({ windowKind: "worker", outcome: "ran" });
    expect(body(2)).not.toHaveProperty("native_pass");
    mockAlone.mockClear();
    await reportWake({ windowKind: "launch", outcome: "ran" });
    expect(mockAlone).not.toHaveBeenCalled();
  });

  it("sends nothing when usage data is off or not yet read", async () => {
    for (const consent of ["denied", "unknown"] as const) {
      useAnalyticsConsent.setState({ consent, hydrated: true });
      await reportWake({ windowKind: "launch", outcome: "ran" });
    }
    expect(mockApiRequest).not.toHaveBeenCalled();
    expect(mockRecordRun).toHaveBeenCalledTimes(2); // the local line still updates
  });

  it("a 404 (a server without the route) disables remote sending for a day", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("not found", 404));
    await reportWake({ windowKind: "processing", outcome: "ran" });
    await new Promise((r) => setTimeout(r, 0));
    expect(telemetryRemoteAllowed()).toBe(false);
    now += TELEMETRY_DISABLED_MS - 1;
    expect(telemetryRemoteAllowed()).toBe(false);
    now += 1;
    expect(telemetryRemoteAllowed()).toBe(true);
  });

  it("other failures neither disable nor surface", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("down", 503));
    await expect(reportWake({ windowKind: "processing", outcome: "ran" })).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
    expect(telemetryRemoteAllowed()).toBe(true);
  });

  it("a history write that fails does not fail the wake", async () => {
    mockRecordRun.mockRejectedValueOnce(new Error("disk"));
    await expect(reportWake({ windowKind: "relaunch", outcome: "ran" })).resolves.toBeUndefined();
  });
});
