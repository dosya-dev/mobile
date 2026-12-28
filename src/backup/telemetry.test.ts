const mockRecordRun = jest.fn(async (..._a: unknown[]) => {});
jest.mock("./history", () => ({ recordBackupRun: (...a: unknown[]) => mockRecordRun(...a) }));
const mockApiRequest = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ ok: true }));
jest.mock("@/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) { super(message); this.status = status; }
  }
  return { apiRequest: (...a: unknown[]) => mockApiRequest(...a), ApiError };
});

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

  it("names what started an Android worker in the word it sends, not in the history", async () => {
    await reportWake({ windowKind: "worker", outcome: "ran", source: "media" });
    expect((mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body).toMatchObject({ window_kind: "worker", outcome: "ran_media" });
    expect(mockRecordRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ran" }));
    expect(telemetryWord("skipped-no-workspace_periodic")).toMatch(/periodic$/);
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
