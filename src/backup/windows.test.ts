/**
 * The windows our own schedulers open: iOS's charge and refresh windows and
 * the Android worker's. The native side, the engine and the transport are
 * stand-ins; background.ts, the settings and the upload store are real.
 */
const mockMem = new Map<string, string>();
jest.mock("@/lib/keychain", () => ({
  getItem: jest.fn(async (k: string) => mockMem.get(k) ?? null),
  setItem: jest.fn(async (k: string, v: string) => { mockMem.set(k, v); }),
  deleteItem: jest.fn(async (k: string) => { mockMem.delete(k); }),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn(async () => true) }));
jest.mock("expo-background-task", () => ({
  registerTaskAsync: jest.fn(async () => {}), unregisterTaskAsync: jest.fn(async () => {}), BackgroundTaskResult: { Success: 1, Failed: 2 },
}));
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => ({ remove: jest.fn() })), MediaType: { photo: "photo", video: "video" } }));
jest.mock("expo-battery", () => ({ BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 }, getBatteryStateAsync: jest.fn(async () => 2) }));
const mockSession = { is: "ready" };
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => (mockSession.is === "ready" ? "dosm_tok" : null), useAuthStore: { getState: () => ({ hydrateForBackground: async () => mockSession.is }) } }));
const mockManualStop = { on: false };
const mockOrder: string[] = [];
const mockEngine = {
  runBackup: jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ enqueued: 0 })),
  dropUnstartedBackupItems: jest.fn(() => 0),
  whenRunIdle: jest.fn(async () => {}),
};
jest.mock("./orchestrator", () => ({
  runBackup: (...a: unknown[]) => { mockOrder.push("run"); return mockEngine.runBackup(...a); },
  dropUnstartedBackupItems: () => mockEngine.dropUnstartedBackupItems(),
  whenRunIdle: () => mockEngine.whenRunIdle(),
  isManuallyStopped: () => mockManualStop.on,
  clearManualStop: jest.fn(),
}));
const mockCloseWindow = jest.fn();
const mockDrainPump = jest.fn(async (_d: number) => {});
jest.mock("@/upload/controller", () => ({
  drainPump: (d: number) => { mockOrder.push("drain"); return mockDrainPump(d); },
  setBackupPumpDeadline: jest.fn(), closeBackupPumpWindow: () => mockCloseWindow(), setBackupForegroundSession: jest.fn(),
}));
jest.mock("./completion", () => ({ whenCompletionsRecorded: async () => {} }));
const mockReportWake = jest.fn(async (..._a: unknown[]) => {});
jest.mock("./telemetry", () => ({ reportWake: (...a: unknown[]) => { mockOrder.push("report"); return mockReportWake(...a); } }));
const mockReminders = jest.fn(async () => {});
jest.mock("./reminders", () => ({ syncBackupReminders: () => { mockOrder.push("reminders"); return mockReminders(); } }));
const mockTransport = {
  settleFinishedJobs: jest.fn(async () => ({ uploaded: 0, requeued: 0 })),
  reconcileQueuedRows: jest.fn(async () => 0),
  queuedJobCount: jest.fn(async () => 0),
  sweepStagedOrphans: jest.fn(async () => {}),
  hasUnsettledResults: jest.fn(async () => false),
};
jest.mock("./transport/backgroundTransport", () => ({
  settleFinishedJobs: () => mockTransport.settleFinishedJobs(),
  reconcileQueuedRows: () => mockTransport.reconcileQueuedRows(),
  queuedJobCount: () => mockTransport.queuedJobCount(),
  sweepStagedOrphans: () => mockTransport.sweepStagedOrphans(),
  hasUnsettledResults: () => mockTransport.hasUnsettledResults(),
}));
jest.mock("./policy", () => ({
  readPolicyInputs: jest.fn(async () => ({ connected: true, onWifi: true, charging: true, batteryPercent: 90 })),
  shouldRunBackup: jest.fn(() => ({ ok: true })),
}));
/** The listeners the module subscribed at import, by event. A `var` without a
 * value: the imports below, and with them the subscriptions, run first. */
// eslint-disable-next-line no-var
var mockOn: Record<string, (e: unknown) => void>;
const mockIos = {
  present: true,
  scheduleCharge: jest.fn(async () => true), scheduleRefresh: jest.fn(async () => true), done: jest.fn(),
};
jest.mock("../../modules/dosya-background-upload", () => ({
  STAGING_MAX_FILES: 200,
  backgroundUploadNative: () => (mockIos.present ? {
    scheduleChargeWindow: async () => true,
    addListener: (event: string, fn: (e: unknown) => void) => { mockOn[event] = fn; return { remove() {} }; },
  } : null),
  scheduleChargeWindowSafe: () => { mockOrder.push("schedule"); return mockIos.scheduleCharge(); },
  scheduleRefreshSafe: () => mockIos.scheduleRefresh(),
  chargeWindowDoneSafe: () => { mockOrder.push("done"); mockIos.done(); },
  onChargeWindow: (fn: (e: unknown) => void) => { (mockOn ??= {}).charge = fn; return () => {}; },
  onChargeWindowExpiring: (fn: (e: unknown) => void) => { (mockOn ??= {}).expiring = fn; return () => {}; },
}));
const mockAndroid = {
  present: false, remainingMs: -1,
  schedule: jest.fn(async (_o: unknown) => true), cancel: jest.fn(async () => {}), arm: jest.fn(async () => true), done: jest.fn(),
};
jest.mock("../../modules/dosya-backup-service", () => ({
  isBackupWorkerAvailable: () => mockAndroid.present,
  scheduleWorkerSafe: (o: unknown) => { mockOrder.push("schedule"); return mockAndroid.schedule(o); },
  cancelWorkerSafe: () => { mockOrder.push("cancel"); return mockAndroid.cancel(); },
  armMediaTriggerSafe: () => mockAndroid.arm(),
  workerWindowRemainingMsSafe: () => mockAndroid.remainingMs,
  workerWindowDoneSafe: (r: string) => { mockOrder.push("done"); mockAndroid.done(r); },
  onWorkerWindow: (fn: (e: unknown) => void) => { (mockOn ??= {}).worker = fn; return () => {}; },
}));

import * as fs from "fs";
import * as path from "path";
import { AppState } from "react-native";
import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { BACKUP_TASK, registerBackupTask, runLaunchBackup, runOptInBackup, startBackgroundUploadEvents, __setChargePauses, __setWorkerReplaceDelay, WORKER_BUDGET_BATTERY_MS } from "./background";
import { useUploadStore } from "@/upload/store";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "./settings";
import { shouldRunBackup } from "./policy";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadBlock } from "@/upload/uploadBlock";

const ran = (over: object = {}) => ({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0, planned: 0, stagingMs: 0, ...over });
const until = async (ok: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const charge = (ms = 10 * 60_000, kind = "charge") => { const now = Date.now(); mockOn.charge({ kind, openedAt: now, deadlineMs: now + ms }); return now + ms; };
const runOpts = (n = 0) => mockEngine.runBackup.mock.calls[n][2] as { window: string; deadlineMs: number; deadline: { deadlineMs: number; hardEndMs: number; signal: AbortSignal }; hold?: string; settled?: boolean; engine?: string };
const engines = () => mockEngine.runBackup.mock.calls.map((_c, n) => runOpts(n).engine ?? "system");

beforeEach(() => {
  jest.clearAllMocks();
  mockMem.clear();
  mockOrder.length = 0;
  mockSession.is = "ready";
  mockManualStop.on = false;
  useUploadBlock.setState({ reason: null });
  mockIos.present = true;
  mockAndroid.present = false;
  mockAndroid.remainingMs = -1;
  mockAndroid.schedule.mockResolvedValue(true);
  mockEngine.runBackup.mockResolvedValue(ran());
  mockTransport.queuedJobCount.mockResolvedValue(0);
  mockTransport.hasUnsettledResults.mockResolvedValue(false);
  __setChargePauses(10, 60);
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }, hydrated: true });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
});

describe("the charge window", () => {
  it("runs once settled, with the event's deadline, asks for the next window first and gives this one back once", async () => {
    mockTransport.settleFinishedJobs.mockResolvedValueOnce({ uploaded: 4, requeued: 0 });
    mockEngine.runBackup.mockResolvedValueOnce(ran({ enqueued: 7, planned: 9, stagingMs: 50 }));
    const end = charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(runOpts()).toMatchObject({ window: "charge", settled: true });
    expect(runOpts().deadline.hardEndMs).toBeLessThan(end);
    expect(runOpts().deadlineMs).toBeLessThan(end);
    expect(mockOrder.indexOf("schedule")).toBeLessThan(mockOrder.indexOf("run"));
    expect(mockIos.scheduleRefresh).toHaveBeenCalled();
    expect(mockIos.done).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "charge", settled: 4, planned: 9, queued: 7, outcome: "ran" }));
  });

  it("fills the system's queue first, then uploads from this process for the rest of the window", async () => {
    charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(engines()).toEqual(["system", "in-process"]);
    const now = Date.now();
    expect(runOpts(0).deadlineMs).toBeLessThanOrEqual(now + 60_000);
    expect(runOpts(1).deadlineMs).toBeGreaterThan(now + 4 * 60_000);
  });

  it("keeps uploading while files go out, topping the system's queue up when it runs low", async () => {
    let left = 6;
    mockEngine.runBackup.mockImplementation(async (...a: unknown[]) => {
      if ((a[2] as { engine?: string }).engine !== "in-process") return ran();
      const taken = Math.min(2, left);
      left -= taken;
      useUploadStore.setState((s) => ({ items: [...s.items, ...Array.from({ length: taken }, (_, i) => ({ id: `bk_${left}_${i}`, status: "done", fileId: "f" }))] }) as never);
      return ran({ enqueued: taken });
    });
    try {
      charge();
      await until(() => mockIos.done.mock.calls.length > 0);
    } finally {
      mockEngine.runBackup.mockReset();
      useUploadStore.setState({ items: [] } as never);
    }
    expect(left).toBe(0);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ queued: 6, settled: 6, outcome: "ran" }));
  });

  it("a round that used up its own time does not end the window", async () => {
    let ahead = 0;
    const real = Date.now;
    const clock = jest.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      mockEngine.runBackup.mockImplementationOnce(async () => { ahead = 61_000; return ran({ enqueued: 5 }); });
      charge();
      await until(() => mockIos.done.mock.calls.length > 0);
      expect(engines().slice(0, 2)).toEqual(["system", "in-process"]);
      expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ran" }));
    } finally {
      clock.mockRestore();
    }
  });

  it("does not upload by itself under a hold: only the system's queue waits for Wi-Fi", async () => {
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "waiting-for-wifi" }).mockReturnValueOnce({ ok: false, reason: "waiting-for-wifi" });
    charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(engines()).toEqual(["system"]);
    expect(runOpts().hold).toBe("wifi");
  });

  it("goes round again as iOS finishes jobs, until nothing is held or queued", async () => {
    startBackgroundUploadEvents();
    mockEngine.runBackup.mockResolvedValueOnce(ran({ enqueued: 150 }));
    mockTransport.queuedJobCount.mockResolvedValue(150);
    __setChargePauses(60_000, 60_000);
    charge();
    await until(() => mockEngine.runBackup.mock.calls.length === 2);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockIos.done).not.toHaveBeenCalled();
    // iOS has finished them all: the event wakes the pass, and starts none of its own.
    mockTransport.hasUnsettledResults.mockResolvedValueOnce(true);
    mockTransport.queuedJobCount.mockResolvedValue(0);
    mockTransport.settleFinishedJobs.mockResolvedValueOnce({ uploaded: 150, requeued: 0 });
    mockEngine.runBackup.mockResolvedValueOnce(ran()).mockResolvedValueOnce(ran({ enqueued: 20 }));
    mockOn.onJobFinished({ jobId: "j", ok: true });
    await until(() => mockIos.done.mock.calls.length > 0);
    // The room that came back goes to the system again.
    expect(engines().slice(0, 4)).toEqual(["system", "in-process", "in-process", "system"]);
    expect(mockEngine.runBackup.mock.calls.every((c) => (c[2] as { window: string }).window === "charge")).toBe(true);
    expect(mockIos.done).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ queued: 170, settled: 150 }));
  });

  it("gives the window back when iOS moves none of the jobs it holds", async () => {
    mockEngine.runBackup.mockResolvedValueOnce(ran({ enqueued: 150 }));
    mockTransport.queuedJobCount.mockResolvedValue(150);
    charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(mockEngine.runBackup).toHaveBeenCalledTimes(2);
  });

  it("keeps what an earlier round did when a later one is not allowed to run", async () => {
    mockEngine.runBackup.mockResolvedValueOnce(ran({ enqueued: 3 }));
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: true }).mockReturnValueOnce({ ok: false, reason: "offline" });
    charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ran", queued: 3 }));
  });

  it("taken back in the middle of a run: the run is told at once, and the window is returned within two seconds", async () => {
    let finishRun: (v: unknown) => void = () => {};
    mockEngine.runBackup.mockImplementationOnce(() => new Promise((r) => { finishRun = r; }));
    charge();
    await until(() => mockEngine.runBackup.mock.calls.length > 0);
    const { deadline } = runOpts();
    expect(deadline.signal.aborted).toBe(false);
    const at = Date.now();
    mockOn.expiring({ kind: "charge" });
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.deadlineMs).toBeLessThanOrEqual(Date.now());
    expect(deadline.hardEndMs).toBeLessThanOrEqual(Date.now());
    expect(mockCloseWindow).toHaveBeenCalledTimes(1);
    // The run never comes back in time.
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "charge", outcome: "deadline" }));
    finishRun(ran());
    await new Promise((r) => setTimeout(r, 30));
    expect(mockIos.done).toHaveBeenCalledTimes(1);
    expect(mockEngine.runBackup).toHaveBeenCalledTimes(1);
  });

  it("a run that stops when told gives the window back straight away", async () => {
    mockEngine.runBackup.mockImplementationOnce((...a: unknown[]) => new Promise((r) => {
      (a[2] as { deadline: { signal: AbortSignal } }).deadline.signal.addEventListener("abort", () => r(ran({ enqueued: 2 })));
    }));
    charge();
    await until(() => mockEngine.runBackup.mock.calls.length > 0);
    const at = Date.now();
    mockOn.expiring({ kind: "charge" });
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(Date.now() - at).toBeLessThan(500);
    expect(mockIos.done).toHaveBeenCalledTimes(1);
  });

  it("closes itself before the deadline when the native side says nothing", async () => {
    let finishRun: (v: unknown) => void = () => {};
    mockEngine.runBackup.mockImplementationOnce(() => new Promise((r) => { finishRun = r; }));
    charge(2_100);
    await until(() => mockIos.done.mock.calls.length > 0);
    finishRun(ran());
    await new Promise((r) => setTimeout(r, 30));
    expect(mockIos.done).toHaveBeenCalledTimes(1);
  });

  it("is given back at once with automatic backup off, and no other one is asked for", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } });
    charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(mockEngine.runBackup).not.toHaveBeenCalled();
    expect(mockIos.scheduleCharge).not.toHaveBeenCalled();
  });
});

/** Every way a window can go without a run, and one where the run throws. */
const NO_RUN: [string, string, () => void][] = [
  ["the phone is locked", "skipped-locked", () => { mockSession.is = "locked"; }],
  ["nobody is signed in", "skipped-no-auth", () => { mockSession.is = "none"; }],
  ["the account is full", "skipped-blocked", () => { useUploadBlock.setState({ reason: "Storage limit reached" }); }],
  ["the user stopped it", "skipped-user-stopped", () => { mockManualStop.on = true; }],
  ["automatic backup is off", "skipped-disabled", () => { useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } }); }],
  ["there is no workspace", "skipped-no-workspace", () => { useWorkspaceStore.setState({ activeId: null, hydrated: true } as never); }],
  ["the phone is offline", "skipped-policy", () => { (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "offline" }); }],
  ["another run is going", "skipped-busy", () => { mockEngine.runBackup.mockResolvedValueOnce(ran({ skipped: true })); }],
  ["the run throws", "failed", () => { mockEngine.runBackup.mockRejectedValueOnce(new Error("database is locked")); }],
];

describe("the charge window is given back once, reported, and followed by the reminders", () => {
  it.each(NO_RUN)("when %s", async (_name, outcome, arrange) => {
    arrange();
    charge();
    await until(() => mockIos.done.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockIos.done).toHaveBeenCalledTimes(1);
    expect(mockReportWake.mock.calls.map((c) => (c[0] as { outcome: string }).outcome)).toEqual([outcome]);
    expect(mockOrder.slice(-3)).toEqual(["report", "reminders", "done"]);
  });

  it("taken back while the last lines are being written: they get the short grace, not their own time", async () => {
    mockReminders.mockImplementationOnce(() => new Promise(() => {}));
    charge();
    await until(() => mockReminders.mock.calls.length > 0);
    expect(mockIos.done).not.toHaveBeenCalled();
    const at = Date.now();
    mockOn.expiring({ kind: "charge" });
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(Date.now() - at).toBeLessThan(1_000);
    expect(mockIos.done).toHaveBeenCalledTimes(1);
  });
});

describe("the refresh window", () => {
  it("settles, reconciles and asks for the next windows, and plans nothing", async () => {
    mockTransport.settleFinishedJobs.mockResolvedValueOnce({ uploaded: 2, requeued: 0 });
    charge(25_000, "refresh");
    await until(() => mockIos.done.mock.calls.length > 0);
    expect(mockTransport.reconcileQueuedRows).toHaveBeenCalledTimes(1);
    expect(mockEngine.runBackup).not.toHaveBeenCalled();
    expect(mockIos.scheduleRefresh).toHaveBeenCalled();
    expect(mockIos.done).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "refresh", settled: 2, outcome: "settled" }));
  });
});

describe("asking for the next window on iOS", () => {
  it("on a launch pass, on turning backup on and after the periodic task", async () => {
    const state = AppState.currentState;
    (AppState as { currentState: string }).currentState = "active";
    try {
      await runLaunchBackup();
      expect(mockIos.scheduleCharge).toHaveBeenCalledTimes(1);
      await runOptInBackup();
      expect(mockIos.scheduleCharge).toHaveBeenCalledTimes(2);
    } finally {
      (AppState as { currentState: string }).currentState = state;
    }
  });
});

describe("the Android worker window", () => {
  const worker = (over: object = {}) => {
    const now = Date.now();
    mockOn.worker({ openedAt: now, deadlineMs: now + 9 * 60_000, charging: true, source: "media", ...over });
    return now;
  };
  beforeEach(() => { mockIos.present = false; mockAndroid.present = true; mockAndroid.remainingMs = 60_000; });

  it("stops when Android has stopped the worker, which sends no event", async () => {
    let signal: AbortSignal | null = null;
    mockEngine.runBackup.mockImplementationOnce((...a: unknown[]) => new Promise((r) => {
      signal = (a[2] as { deadline: { signal: AbortSignal } }).deadline.signal;
      signal.addEventListener("abort", () => r(ran()));
    }));
    worker();
    await until(() => signal !== null);
    mockAndroid.remainingMs = -1;
    await until(() => mockAndroid.done.mock.calls.length > 0);
    expect(mockCloseWindow).toHaveBeenCalled();
    expect(mockAndroid.done).toHaveBeenCalledTimes(1);
  });

  it("index.js registers the headless task that keeps timers running in the window", () => {
    const entry = fs.readFileSync(path.join(__dirname, "..", "..", "index.js"), "utf8");
    expect(entry).toMatch(/^AppRegistry\.registerHeadlessTask\("DosyaBackupWindow"/m);
  });

  it("runs, drains the pump, schedules the next run and gives the window back once", async () => {
    const at = worker();
    await until(() => mockAndroid.done.mock.calls.length > 0);
    expect(mockOrder.filter((o, i) => o !== mockOrder[i - 1])).toEqual(["run", "drain", "schedule", "report", "reminders", "done"]);
    expect(runOpts()).toMatchObject({ window: "worker" });
    expect(runOpts().deadlineMs).toBeLessThan(at + 9 * 60_000);
    expect(mockAndroid.done.mock.calls).toEqual([["ok"]]);
    expect(mockAndroid.schedule).toHaveBeenCalledWith({ ...DEFAULT_BACKUP_SETTINGS.androidWorkerConstraints, initialDelayMinutes: 15 });
    expect(mockAndroid.arm).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "worker", source: "media", outcome: "ran" }));
  });

  it("off the charger it takes four minutes, not nine", async () => {
    const at = worker({ charging: false });
    await until(() => mockAndroid.done.mock.calls.length > 0);
    expect(runOpts().deadlineMs).toBeLessThanOrEqual(at + WORKER_BUDGET_BATTERY_MS + 50);
  });

  it.each(NO_RUN)("is given back once when %s", async (_name, outcome, arrange) => {
    arrange();
    // The settings changing is a cancel of its own; this is about the window's.
    await new Promise((r) => setTimeout(r, 5));
    mockAndroid.cancel.mockClear();
    worker();
    await until(() => mockAndroid.done.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockAndroid.done.mock.calls).toEqual([[outcome === "failed" ? "retry" : "ok"]]);
    expect(mockReportWake.mock.calls.map((c) => (c[0] as { outcome: string }).outcome)).toEqual([outcome]);
    // Native enqueues the next run by itself, so a backup that is off has to
    // be taken away here; anything else must leave the schedule alone.
    expect(mockAndroid.cancel).toHaveBeenCalledTimes(outcome === "skipped-disabled" ? 1 : 0);
  });

  it("asks for another try when the run threw", async () => {
    mockEngine.runBackup.mockRejectedValueOnce(new Error("database is locked"));
    worker();
    await until(() => mockAndroid.done.mock.calls.length > 0);
    expect(mockAndroid.done.mock.calls).toEqual([["retry"]]);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
  });
});

describe("Android's scheduler", () => {
  beforeEach(() => { mockIos.present = false; mockAndroid.present = true; });

  it("takes the shared task off the schedule once, and never registers it", async () => {
    await registerBackupTask();
    await registerBackupTask();
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledTimes(1);
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledWith(BACKUP_TASK);
    expect(BackgroundTask.registerTaskAsync).not.toHaveBeenCalled();
    expect(mockAndroid.schedule).toHaveBeenCalledTimes(2);
  });

  it("takes it off wherever the worker is scheduled, not only at registration", async () => {
    await runOptInBackup();
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledWith(BACKUP_TASK);
    expect(BackgroundTask.registerTaskAsync).not.toHaveBeenCalled();
  });

  it("does not unregister what is not registered", async () => {
    (TaskManager.isTaskRegisteredAsync as jest.Mock).mockResolvedValueOnce(false);
    await registerBackupTask();
    expect(BackgroundTask.unregisterTaskAsync).not.toHaveBeenCalled();
  });

  it("falls back to the shared task when the worker is refused, and retires it again later", async () => {
    await registerBackupTask();
    mockAndroid.schedule.mockResolvedValueOnce(false);
    await registerBackupTask();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledTimes(1);
    await registerBackupTask();
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledTimes(2);
  });

  it("schedules nothing while automatic backup is off", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } });
    mockOrder.length = 0;
    await registerBackupTask();
    expect(mockAndroid.schedule).not.toHaveBeenCalled();
    expect(BackgroundTask.registerTaskAsync).not.toHaveBeenCalled();
  });

  it("an older binary keeps the shared task", async () => {
    mockAndroid.present = false;
    await registerBackupTask();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledTimes(1);
  });

  it("a changed constraint replaces the enqueued work; turning backup off takes it away", async () => {
    await useBackupSettings.getState().update({ wifiOnly: false });
    await until(() => mockOrder.includes("schedule"));
    expect(mockOrder).toEqual(["cancel", "schedule"]);
    expect(mockAndroid.schedule).toHaveBeenCalledWith(expect.objectContaining({ requiresUnmetered: false }));
    mockOrder.length = 0;
    await useBackupSettings.getState().update({ autoBackup: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockOrder).toEqual(["cancel"]);
  });

  it("turning backup off inside a worker window takes the work away at once", async () => {
    mockAndroid.remainingMs = 60_000;
    await useBackupSettings.getState().update({ autoBackup: false });
    await until(() => mockAndroid.cancel.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 10));
    expect(mockOrder).toEqual(["cancel"]);
  });

  it("a changed limit never cancels from inside a worker window, nor for the settings being read", async () => {
    mockAndroid.remainingMs = 60_000;
    await useBackupSettings.getState().update({ wifiOnly: false });
    expect(mockAndroid.cancel).not.toHaveBeenCalled();
    // The window ends: everything enqueued under the old limits is replaced.
    __setWorkerReplaceDelay(20);
    mockOn.worker({ openedAt: Date.now(), deadlineMs: Date.now() + 9 * 60_000, charging: true, source: "periodic" });
    await until(() => mockAndroid.done.mock.calls.length > 0);
    expect(mockAndroid.cancel).not.toHaveBeenCalled();
    mockAndroid.remainingMs = -1;
    await until(() => mockAndroid.cancel.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(mockAndroid.cancel).toHaveBeenCalledTimes(1);
    expect(mockAndroid.schedule).toHaveBeenLastCalledWith(expect.objectContaining({ requiresUnmetered: false }));
    mockAndroid.cancel.mockClear();
    useBackupSettings.setState({ hydrated: false });
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true } });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockAndroid.cancel).not.toHaveBeenCalled();
  });
});
