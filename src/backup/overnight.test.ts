jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "dosm_tok" }));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
const mockPending = { n: 0 };
jest.mock("./ledger", () => ({ countByStatus: jest.fn(async () => ({ pending: mockPending.n })) }));
const mockStopped = { value: false };
const mockRun = jest.fn();
const mockDrop = jest.fn(() => 0);
jest.mock("./orchestrator", () => ({
  runBackup: (...a: unknown[]) => mockRun(...a), dropUnstartedBackupItems: () => mockDrop(),
  isManuallyStopped: () => mockStopped.value, whenRunIdle: async () => {},
}));
const mockRecord = jest.fn(async (..._a: unknown[]) => {});
jest.mock("./history", () => ({ recordBackupRun: (r: unknown) => mockRecord(r) }));
const mockReminders = jest.fn(async () => {});
jest.mock("./reminders", () => ({ syncBackupReminders: () => mockReminders() }));
jest.mock("./completion", () => ({ whenCompletionsRecorded: async () => {} }));
const mockDrain = jest.fn(async (_d: number) => {});
const mockDeadline = jest.fn();
const mockForeground = jest.fn();
jest.mock("@/upload/controller", () => ({
  drainPump: (d: number) => mockDrain(d), setBackupPumpDeadline: (d: number | null) => mockDeadline(d), setBackupForegroundSession: (on: boolean) => mockForeground(on),
}));
const mockHold = { reason: null as string | null };
const mockBegin = jest.fn();
const mockEnd = jest.fn();
jest.mock("@/upload/pacing", () => ({ beginManualRunOverride: (m: boolean) => mockBegin(m), endManualRunSequence: () => mockEnd(), getBackupHold: () => mockHold.reason }));

import { OVERNIGHT_FOREGROUND_SESSION, isOvernightSessionActive, runOvernightSession, __setOvernightPauses, type OvernightProgress } from "./overnight";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadBlock } from "@/upload/uploadBlock";
import { useUploadStore } from "@/upload/store";

const summary = (over: object = {}) => ({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0, ...over });

beforeEach(() => {
  jest.clearAllMocks();
  mockRun.mockReset().mockResolvedValue(summary());
  mockPending.n = 0;
  mockStopped.value = false;
  mockHold.reason = null;
  __setOvernightPauses(10, 5);
  useUploadBlock.setState({ reason: null });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
});

it("runs in this process without a deadline, pass after pass, until nothing is left", async () => {
  mockPending.n = 5;
  mockRun.mockResolvedValueOnce(summary({ deduped: 3 })).mockImplementationOnce(async () => { mockPending.n = 0; return summary(); });
  const seen: OvernightProgress[] = [];
  expect(await runOvernightSession({ onProgress: (p) => seen.push(p) })).toBe("done");
  expect(mockRun).toHaveBeenCalledTimes(2);
  const opts = mockRun.mock.calls[0][2] as { engine: string; deadline: { deadlineMs: number }; auto?: boolean };
  expect(opts.engine).toBe("in-process");
  expect(opts.deadline.deadlineMs).toBe(Number.POSITIVE_INFINITY);
  expect(opts.auto).toBeUndefined(); // the whole library, not what is new
  expect(mockDrain).toHaveBeenCalledWith(Number.POSITIVE_INFINITY);
  expect(mockBegin).toHaveBeenCalledWith(false); // never over mobile data
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(seen.at(-1)).toMatchObject({ remaining: 0 });
});

it("stops on abort: the run's deadline is now, what had not started is dropped, and the pump is left open", async () => {
  const abort = new AbortController();
  let during = Number.POSITIVE_INFINITY;
  mockRun.mockImplementationOnce(async (...a: unknown[]) => {
    const { deadline } = a[2] as { deadline: { deadlineMs: number; signal: AbortSignal } };
    abort.abort();
    during = deadline.deadlineMs;
    expect(deadline.signal.aborted).toBe(true);
    return summary({ enqueued: 4 });
  });
  mockPending.n = 9;
  // An upload on its way does not hold the session up.
  mockDrain.mockImplementationOnce(() => new Promise(() => {}));
  expect(await runOvernightSession({ signal: abort.signal })).toBe("stopped");
  expect(during).toBeLessThanOrEqual(Date.now());
  expect(mockRun).toHaveBeenCalledTimes(1);
  expect(mockDrop).toHaveBeenCalledTimes(2);
  expect(mockDeadline.mock.calls.map((c) => c[0])).toEqual([expect.any(Number), null]);
  expect(mockEnd).toHaveBeenCalledTimes(1);
});

it("starts nothing for a signal that has fired, or after Stop", async () => {
  const abort = new AbortController();
  abort.abort();
  expect(await runOvernightSession({ signal: abort.signal })).toBe("stopped");
  mockStopped.value = true;
  expect(await runOvernightSession()).toBe("stopped");
  expect(mockRun).not.toHaveBeenCalled();
});

it("waits for the Wi-Fi to come back instead of giving the night up", async () => {
  mockPending.n = 2;
  mockHold.reason = "waiting for Wi-Fi";
  mockRun.mockResolvedValueOnce(summary()).mockImplementationOnce(async () => { mockPending.n = 0; return summary(); });
  const session = runOvernightSession();
  await new Promise((r) => setTimeout(r, 40));
  expect(mockRun).toHaveBeenCalledTimes(1);
  mockHold.reason = null;
  expect(await session).toBe("done");
});

it("gives up on files that will not go, and stops at a full workspace", async () => {
  mockPending.n = 1;
  expect(await runOvernightSession()).toBe("incomplete");
  expect(mockRun).toHaveBeenCalledTimes(3);
  mockRun.mockImplementationOnce(async () => { useUploadBlock.setState({ reason: "Storage limit reached." }); return summary(); });
  expect(await runOvernightSession()).toBe("blocked");
});

it("keeps the background URLSession until the foreground one is measured to be faster", async () => {
  expect(OVERNIGHT_FOREGROUND_SESSION).toBe(false);
  await runOvernightSession();
  expect(mockForeground.mock.calls).toEqual([[false], [false]]);
});

it("says it is on for the whole session, between its passes too", async () => {
  mockPending.n = 1;
  const seen: boolean[] = [];
  mockDrain.mockImplementationOnce(async () => { seen.push(isOvernightSessionActive()); });
  mockRun.mockResolvedValueOnce(summary()).mockImplementationOnce(async () => { mockPending.n = 0; return summary(); });
  expect(isOvernightSessionActive()).toBe(false);
  const session = runOvernightSession({ onProgress: () => { seen.push(isOvernightSessionActive()); } });
  await session;
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every(Boolean)).toBe(true);
  expect(isOvernightSessionActive()).toBe(false);
});

it("leaves one row with the files it backed up, then brings the reminders up to date", async () => {
  mockRun.mockImplementationOnce(async () => {
    useUploadStore.setState({ items: ["a", "b"].map((id) => ({ id: `bk_${id}`, status: "done", fileId: id })) } as never);
    return summary({ enqueued: 2 });
  });
  await runOvernightSession();
  expect(mockRecord.mock.calls).toEqual([[expect.objectContaining({ window_kind: "overnight", settled: 2, outcome: "ran" })]]);
  expect(mockRecord.mock.invocationCallOrder[0]).toBeLessThan(mockReminders.mock.invocationCallOrder[0]);
  useUploadStore.setState({ items: [] } as never);
  mockRecord.mockClear();
  await runOvernightSession();
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockReminders).toHaveBeenCalledTimes(2);
});
