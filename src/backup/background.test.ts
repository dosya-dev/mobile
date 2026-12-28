const mockSecureMem = new Map<string, string>();
// Set to make every keychain read throw, as iOS does before the first unlock.
const mockKeychainLocked = { value: false };
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => {
    if (mockKeychainLocked.value) throw new Error("User interaction is not allowed.");
    return mockSecureMem.has(k) ? mockSecureMem.get(k)! : null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockSecureMem.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockSecureMem.delete(k); }),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn(async () => false) }));
jest.mock("expo-background-task", () => ({
  registerTaskAsync: jest.fn(async () => {}),
  unregisterTaskAsync: jest.fn(async () => {}),
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));
const mockMediaListener = { remove: jest.fn() };
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => mockMediaListener), MediaType: { photo: "photo", video: "video" } }));
const mockManuallyStopped = { value: false };
jest.mock("./orchestrator", () => ({
  whenRunIdle: jest.fn(async () => {}),
  runBackup: jest.fn(async () => ({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0 })),
  isManuallyStopped: jest.fn(() => mockManuallyStopped.value),
  clearManualStop: jest.fn(() => { mockManuallyStopped.value = false; }),
  dropUnstartedBackupItems: jest.fn(() => 0),
}));
// The session read every entry makes; "ready" unless a spec locks it.
const mockHydrateForBackground = jest.fn(async (): Promise<"ready" | "locked" | "none"> => "ready");
jest.mock("@/auth/authStore", () => ({
  getAccessToken: jest.fn(() => "dosm_tok"),
  onBeforeSignOut: (fn: () => Promise<void>) => { mockBeforeSignOut.add(fn); return () => { mockBeforeSignOut.delete(fn); }; },
  useAuthStore: { getState: () => ({ hydrateForBackground: () => mockHydrateForBackground() }) },
}));
const mockBeforeSignOut = new Set<() => Promise<void>>();
const mockHostUpload = {
  sync: jest.fn(async () => "enabled"), daily: jest.fn(async () => {}), signOut: jest.fn(async () => {}), stopWatching: jest.fn(),
};
jest.mock("./hostUpload", () => ({
  syncHostUpload: () => mockHostUpload.sync(), syncHostUploadDaily: () => mockHostUpload.daily(),
  signOutHostUpload: () => mockHostUpload.signOut(), watchHostUpload: () => () => { mockHostUpload.stopWatching(); },
}));
const mockWorkerLink = { sync: jest.fn(async () => "linked"), forget: jest.fn(async () => {}), stopWatching: jest.fn() };
jest.mock("./workerLink", () => ({
  syncWorkerLink: () => mockWorkerLink.sync(), forgetWorkerLink: () => mockWorkerLink.forget(), watchWorkerLink: () => () => { mockWorkerLink.stopWatching(); },
  workerWindowEnded: async () => {},
}));
const mockDrainPump = jest.fn(async (_deadlineMs: number) => {});
const mockSetPumpDeadline = jest.fn();
jest.mock("@/upload/controller", () => ({ drainPump: (d: number) => mockDrainPump(d), setBackupPumpDeadline: (d: number | null) => mockSetPumpDeadline(d), closeBackupPumpWindow: jest.fn(), setBackupForegroundSession: jest.fn() }));
const mockRecorded = jest.fn(async () => {});
jest.mock("./completion", () => ({ whenCompletionsRecorded: () => mockRecorded() }));
const mockReportWake = jest.fn(async (..._a: unknown[]) => {});
jest.mock("./telemetry", () => ({ reportWake: (...a: unknown[]) => mockReportWake(...a) }));
const mockBattery = { state: 2 };
jest.mock("expo-battery", () => ({
  BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 },
  getBatteryStateAsync: jest.fn(async () => mockBattery.state),
}));
// The iOS background transport, and the native module behind it. Both are
// absent on Android, which `mockNativePresent` toggles.
const mockTransport = {
  settleFinishedJobs: jest.fn(async () => ({ uploaded: 0, requeued: 0 })),
  reconcileQueuedRows: jest.fn(async () => 0),
  queuedJobCount: jest.fn(async () => 0),
  sweepStagedOrphans: jest.fn(async () => {}),
  hasUnsettledResults: jest.fn(async () => false),
};
// Passthrough arrows, not the object itself: the factory runs at the first
// require (above these `const` initializers), so it may only DEREFERENCE
// mockTransport later, when a call actually comes in.
jest.mock("./transport/backgroundTransport", () => ({
  settleFinishedJobs: () => mockTransport.settleFinishedJobs(),
  reconcileQueuedRows: () => mockTransport.reconcileQueuedRows(),
  queuedJobCount: () => mockTransport.queuedJobCount(),
  sweepStagedOrphans: () => mockTransport.sweepStagedOrphans(),
  hasUnsettledResults: () => mockTransport.hasUnsettledResults(),
}));
const mockNativeListeners: Record<string, (p: unknown) => void> = {};
const mockNativeSub = { remove: jest.fn() };
const mockNativePresent = { value: true };
const mockNative: { addListener: jest.Mock; finishRelaunch?: jest.Mock; relaunchWindowRemainingMs?: jest.Mock; relaunchWindowOpenedAt?: jest.Mock } = {
  finishRelaunch: jest.fn(async () => {}),
  addListener: jest.fn((event: string, fn: (p: unknown) => void) => {
    mockNativeListeners[event] = fn;
    return mockNativeSub;
  }),
};
jest.mock("../../modules/dosya-background-upload", () => ({
  backgroundUploadNative: () => (mockNativePresent.value ? mockNative : null),
  STAGING_MAX_FILES: 200,
  scheduleChargeWindowSafe: jest.fn(async () => false), scheduleRefreshSafe: jest.fn(async () => false), chargeWindowDoneSafe: jest.fn(),
  onChargeWindow: jest.fn(() => () => {}), onChargeWindowExpiring: jest.fn(() => () => {}),
}));
jest.mock("./policy", () => ({
  readPolicyInputs: jest.fn(async () => ({ connected: true, onWifi: true, charging: true, batteryPercent: 90 })),
  shouldRunBackup: jest.fn(() => ({ ok: true })),
}));

import * as fs from "fs";
import * as path from "path";
import { AppState, Platform } from "react-native";
import * as TaskManager from "expo-task-manager";
import {
  runBackupIfAllowed, startMediaChangeListener, startAutoBackupTriggers, registerBackupTask,
  defineBackupTask, startBackgroundUploadEvents, settleBackgroundUploads, __settleIdle, BACKUP_TASK,
  runOptInBackup, runLaunchBackup, WORKER_BUDGET_CHARGING_MS, WORKER_BUDGET_BATTERY_MS,
} from "./background";
import { dropUnstartedBackupItems } from "./orchestrator";
import { useBackupRun } from "./runState";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS, __resetBackupSettingsHydration, getLastRunAt } from "./settings";
import { DEFAULT_BACKUP_FILTERS } from "./filters";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { runBackup } from "./orchestrator";
import { getAccessToken } from "@/auth/authStore";
import { useUploadBlock, UPLOAD_BLOCK_KEY, __resetUploadBlockHydration } from "@/upload/uploadBlock";
import { useUploadStore } from "@/upload/store";
import { shouldRunBackup } from "./policy";
import * as MediaLibrary from "expo-media-library";
import * as BackgroundTask from "expo-background-task";
import * as i18n from "@/lib/i18n";
import { usePlayerStore } from "@/player/playerStore";

// Captured at file load, before beforeEach clears mocks: proves the task was
// defined at module scope (not inside a React effect).
const defineCallsAtLoad = (TaskManager.defineTask as jest.Mock).mock.calls.length;
// The periodic handler the OS invokes, captured here for the same reason:
// beforeEach clears the recorded calls it came from.
const taskHandler = (TaskManager.defineTask as jest.Mock).mock.calls[0][1] as () => Promise<unknown>;

// AppState drives the foreground catch-up run; the real one needs a native
// module. clearAllMocks() only clears recorded calls, so this survives.
const mockAppStateSub = { remove: jest.fn() };
jest.spyOn(AppState, "addEventListener").mockReturnValue(mockAppStateSub as never);

beforeEach(() => {
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }, hydrated: true });
  useWorkspaceStore.setState({ activeId: "w1" } as never);
  useUploadBlock.setState({ reason: null });
  usePlayerStore.setState({ listening: false });
  mockSecureMem.clear();
  mockKeychainLocked.value = false;
  mockBattery.state = 2;
  __resetUploadBlockHydration();
  jest.clearAllMocks();
  mockHydrateForBackground.mockResolvedValue("ready");
  (dropUnstartedBackupItems as jest.Mock).mockReturnValue(0);
});

describe("headless boot", () => {
  it("index.js imports the backup task module at module scope, so a headless Android process defines the task", () => {
    // The Android worker delivers its event to a process that never evaluates
    // app/_layout.tsx; without this import defineBackupTask() never runs there
    // and TaskManager parks the event until the worker is killed.
    const entry = fs.readFileSync(path.join(__dirname, "..", "..", "index.js"), "utf8");
    expect(entry).toMatch(/^import "\.\/src\/backup\/background";$/m);
  });
});

describe("runBackupIfAllowed - the keychain before first unlock", () => {
  it("reads the session on every entry, and a locked keychain skips without stamping or signing out", async () => {
    mockHydrateForBackground.mockResolvedValueOnce("locked");
    expect(await runBackupIfAllowed()).toBe("skipped-locked");
    expect(mockHydrateForBackground).toHaveBeenCalledTimes(1);
    expect(runBackup).not.toHaveBeenCalled();
    expect(await getLastRunAt()).toBeNull();
  });

  it("a keychain with no session is a sign-out, not a lock", async () => {
    mockHydrateForBackground.mockResolvedValueOnce("none");
    expect(await runBackupIfAllowed()).toBe("skipped-no-auth");
  });

  it("locked settings read as locked, never as auto-backup off", async () => {
    // The session read came through, the settings read did not: the in-memory
    // defaults (autoBackup false) say nothing about the user's choice.
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } });
    __resetBackupSettingsHydration();
    mockKeychainLocked.value = true;
    expect(await runBackupIfAllowed()).toBe("skipped-locked");
    expect(runBackup).not.toHaveBeenCalled();
    // And nothing is memoised: once the phone unlocks the next entry runs.
    mockKeychainLocked.value = false;
    mockSecureMem.set("dosya.backup.settings", JSON.stringify({ ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }));
    expect(await runBackupIfAllowed()).toBe("ran");
  });
});

describe("runBackupIfAllowed - a run already in flight", () => {
  it("reports the skip distinctly and stamps no last run", async () => {
    (runBackup as jest.Mock).mockResolvedValueOnce({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0, skipped: true });
    expect(await runBackupIfAllowed()).toBe("skipped-busy");
    expect(await getLastRunAt()).toBeNull();
  });

  it("a real run that found nothing still counts as a run", async () => {
    (runBackup as jest.Mock).mockResolvedValueOnce({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0 });
    expect(await runBackupIfAllowed()).toBe("ran");
    expect(await getLastRunAt()).not.toBeNull();
  });
});

describe("runBackupIfAllowed - policy holds inside a window", () => {
  it("outside a window a hold skips, as before", async () => {
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "waiting-for-wifi" });
    expect(await runBackupIfAllowed(undefined, { deadlineMs: Date.now() + 10_000 })).toBe("skipped-policy");
  });

  it("inside a window, Wi-Fi-only off Wi-Fi runs with a wifi hold", async () => {
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "waiting-for-wifi" });
    expect(await runBackupIfAllowed(undefined, { deadlineMs: Date.now() + 10_000, window: "relaunch" })).toBe("ran");
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ hold: "wifi", window: "relaunch" }));
  });

  it("inside a window, charger, battery and heat holds run with a power hold", async () => {
    for (const reason of ["waiting-for-charge", "low-battery"]) {
      (runBackup as jest.Mock).mockClear();
      (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason });
      expect(await runBackupIfAllowed(undefined, { deadlineMs: Date.now() + 10_000, window: "relaunch" })).toBe("ran");
      expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ hold: "power" }));
    }
    (runBackup as jest.Mock).mockClear();
    usePlayerStore.setState({ listening: true });
    expect(await runBackupIfAllowed(undefined, { deadlineMs: Date.now() + 10_000, window: "relaunch" })).toBe("ran");
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ hold: "power" }));
  });

  it("inside a window, offline still skips - planning needs the API", async () => {
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "offline" });
    expect(await runBackupIfAllowed(undefined, { deadlineMs: Date.now() + 10_000, window: "relaunch" })).toBe("skipped-policy");
  });

  it("a window means nothing without the native transport (Android)", async () => {
    mockNativePresent.value = false;
    try {
      (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "waiting-for-wifi" });
      expect(await runBackupIfAllowed(undefined, { deadlineMs: Date.now() + 10_000, window: "worker" })).toBe("skipped-policy");
    } finally {
      mockNativePresent.value = true;
    }
  });
});

describe("runBackupIfAllowed - records the run", () => {
  // "Protected" needs a recorded run. Only the manual button wrote the time,
  // so an automatic pass that checked everything still left the screen at
  // "Start backup · Never run" (1.2.1 build 71).
  it("records the last-run time after an automatic pass", async () => {
    expect(await runBackupIfAllowed()).toBe("ran");
    expect(await getLastRunAt()).not.toBeNull();
  });

  it("does not record one when the pass was skipped", async () => {
    mockManuallyStopped.value = true;
    try {
      expect(await runBackupIfAllowed()).toBe("skipped-user-stopped");
      expect(await getLastRunAt()).toBeNull();
    } finally {
      mockManuallyStopped.value = false;
    }
  });
});

describe("runOptInBackup", () => {
  // Turning automatic backup on, or signing in, fires none of the auto
  // triggers, so these call it. A sign-out's purge sets the manual-stop latch
  // (stopBackup) and it outlived the next sign-in, blocking every auto run
  // until a tap (Firat, 1.2.1 build 69).
  it("runs now, clearing a manual stop left by a sign-out", async () => {
    mockManuallyStopped.value = true;
    expect(await runOptInBackup()).toBe("ran");
    expect(runBackup).toHaveBeenCalled();
    expect(mockManuallyStopped.value).toBe(false);
  });

  it("still applies every other gate", async () => {
    // Signed out for the whole call (the settle step reads the token too).
    (getAccessToken as jest.Mock).mockReturnValue(null);
    try {
      expect(await runOptInBackup()).toBe("skipped-no-auth");
      expect(runBackup).not.toHaveBeenCalled();
    } finally {
      (getAccessToken as jest.Mock).mockReturnValue("dosm_tok");
    }
  });
});

describe("runBackupIfAllowed", () => {
  it("does not start an automatic run while music is playing", async () => {
    usePlayerStore.setState({ listening: true });
    expect(await runBackupIfAllowed()).toBe("skipped-policy");
    expect(runBackup).not.toHaveBeenCalled();
  });

  it("skips when signed out (no access token)", async () => {
    (getAccessToken as jest.Mock).mockReturnValueOnce(null);
    expect(await runBackupIfAllowed()).toBe("skipped-no-auth");
    expect(runBackup).not.toHaveBeenCalled();
  });

  it("skips when auto-backup is blocked by a prior fatal error (e.g. quota)", async () => {
    useUploadBlock.setState({ reason: "Storage limit reached." });
    expect(await runBackupIfAllowed()).toBe("skipped-blocked");
    expect(runBackup).not.toHaveBeenCalled();
    useUploadBlock.setState({ reason: null });
  });

  it("stays blocked after an app restart: a persisted quota block gates the run", async () => {
    // Fresh process: nothing in memory, but the block was persisted last session.
    mockSecureMem.set(UPLOAD_BLOCK_KEY, "Storage limit reached.");
    expect(await runBackupIfAllowed()).toBe("skipped-blocked");
    expect(runBackup).not.toHaveBeenCalled();
    expect(useUploadBlock.getState().reason).toBe("Storage limit reached.");
  });

  it("skips after a manual Stop until the user starts again (no 2s auto-restart)", async () => {
    mockManuallyStopped.value = true;
    expect(await runBackupIfAllowed()).toBe("skipped-user-stopped");
    expect(runBackup).not.toHaveBeenCalled();
    mockManuallyStopped.value = false;
    expect(await runBackupIfAllowed()).toBe("ran");
  });

  it("runs when enabled, has a workspace, and policy allows", async () => {
    expect(await runBackupIfAllowed()).toBe("ran");
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
  });
  it("skips when auto-backup is disabled", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } });
    expect(await runBackupIfAllowed()).toBe("skipped-disabled");
    expect(runBackup).not.toHaveBeenCalled();
  });
  it("loads persisted settings first - a headless run has no React tree to have hydrated them", async () => {
    // The exact production shape: auto-backup was switched on in a PREVIOUS app
    // session, so it lives in SecureStore while this process still holds the
    // in-memory defaults (autoBackup: false). Reading the store without
    // hydrating first reports "disabled" and the periodic backup never runs.
    mockSecureMem.set("dosya.backup.settings", JSON.stringify({ ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }));
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } });
    __resetBackupSettingsHydration();
    expect(await runBackupIfAllowed()).toBe("ran");
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
  });
  it("does not resurrect auto-backup that was switched off in this session", async () => {
    // Guard on the fix above: once hydrated, a stale persisted value must not
    // clobber the live one (update() persists, so re-reading is redundant).
    mockSecureMem.set("dosya.backup.settings", JSON.stringify({ ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }));
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false }, hydrated: true });
    expect(await runBackupIfAllowed()).toBe("skipped-disabled");
    expect(runBackup).not.toHaveBeenCalled();
  });
  it("skips when there is no active workspace", async () => {
    useWorkspaceStore.setState({ activeId: null } as never);
    expect(await runBackupIfAllowed()).toBe("skipped-no-workspace");
  });
  it("skips when policy blocks", async () => {
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "waiting-for-wifi" });
    expect(await runBackupIfAllowed()).toBe("skipped-policy");
    expect(runBackup).not.toHaveBeenCalled();
  });
});

describe("module-scope task definition", () => {
  it("defines the task at module load and is idempotent", () => {
    expect(defineCallsAtLoad).toBeGreaterThanOrEqual(1);
    (TaskManager.defineTask as jest.Mock).mockClear();
    defineBackupTask(); // already defined - must be a no-op
    expect(TaskManager.defineTask).not.toHaveBeenCalled();
  });
});

describe("registration + media listener", () => {
  it("registers the background task by name", async () => {
    await registerBackupTask();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith(BACKUP_TASK, expect.any(Object));
  });
  it("asks for the shortest cadence Android will honour (WorkManager's 15-minute floor)", async () => {
    await registerBackupTask();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith(BACKUP_TASK, { minimumInterval: 15 });
  });
});

describe("startAutoBackupTriggers", () => {
  it("watches the media library for the whole signed-in session, not just one screen", () => {
    const dispose = startAutoBackupTriggers();
    expect(MediaLibrary.addListener).toHaveBeenCalledTimes(1);
    dispose();
    expect(mockMediaListener.remove).toHaveBeenCalled();
  });

  it("runs a catch-up when the app is foregrounded, so time spent closed is reconciled", async () => {
    const dispose = startAutoBackupTriggers();
    const onChange = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)?.[1] as (s: string) => void;
    onChange("active");
    // The catch-up waits on the settle that precedes it (see the wake-up
    // wiring specs below), so the run is two ticks out, not one.
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    dispose();
  });

  it("does not run a catch-up when merely going to background", async () => {
    const dispose = startAutoBackupTriggers();
    const onChange = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)?.[1] as (s: string) => void;
    onChange("background");
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).not.toHaveBeenCalled();
    dispose();
  });
  it("triggers a gated run on a media-library change and disposes cleanly", async () => {
    const dispose = startMediaChangeListener(0); // no debounce in the test
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls[0][0];
    cb({ hasIncrementalChanges: true, insertedAssets: [{ id: "x" }] });
    await new Promise((r) => setTimeout(r, 0));
    // Payload entries without a known mediaType are filtered out -> plain auto run.
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    dispose();
    expect(mockMediaListener.remove).toHaveBeenCalled();
  });
});

describe("targeted runs from media-change payloads", () => {
  it("passes the inserted assets through so the run skips scanning entirely", async () => {
    const dispose = startMediaChangeListener(0);
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls.at(-1)[0];
    cb({
      insertedAssets: [
        { id: "ph1", filename: "IMG_1.jpg", creationTime: 1710000000000, modificationTime: 1710000005000, mediaType: "photo" },
        { id: "vid1", filename: "MOV_1.mp4", creationTime: 1710000001000, modificationTime: 1710000006000, mediaType: "video" },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, {
      auto: true,
      targetedAssets: [
        { id: "ph1", filename: "IMG_1.jpg", createdAt: 1710000000, modifiedAt: 1710000005, mediaType: "photo" },
        { id: "vid1", filename: "MOV_1.mp4", createdAt: 1710000001, modifiedAt: 1710000006, mediaType: "video" },
      ],
    });
    dispose();
  });

  it("drops inserted assets the filters exclude", async () => {
    useBackupSettings.setState({
      settings: {
        ...DEFAULT_BACKUP_SETTINGS, autoBackup: true,
        filters: { ...DEFAULT_BACKUP_FILTERS, mediaTypes: ["photo"] },
      },
    });
    const dispose = startMediaChangeListener(0);
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls.at(-1)[0];
    cb({
      insertedAssets: [
        { id: "vid1", filename: "MOV_1.mp4", creationTime: 1710000001000, mediaType: "video" },
        { id: "ph1", filename: "IMG_1.jpg", creationTime: 1710000000000, mediaType: "photo" },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    // A brand-new photo arriving here must obey the same filters as a scan -
    // this path bypasses the scanner entirely. (No modificationTime on the
    // payload -> mapped to 0, and the upload skips the mtime header.)
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, {
      auto: true,
      targetedAssets: [{ id: "ph1", filename: "IMG_1.jpg", createdAt: 1710000000, modifiedAt: 0, mediaType: "photo" }],
    });
    dispose();
  });

  it("runs a plain incremental scan when the filters exclude everything inserted", async () => {
    useBackupSettings.setState({
      settings: {
        ...DEFAULT_BACKUP_SETTINGS, autoBackup: true,
        filters: { ...DEFAULT_BACKUP_FILTERS, mediaTypes: ["photo"] },
      },
    });
    const dispose = startMediaChangeListener(0);
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls.at(-1)[0];
    cb({ insertedAssets: [{ id: "vid1", filename: "MOV_1.mp4", creationTime: 1, mediaType: "video" }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    dispose();
  });

  it("abandons the targeted path entirely when an album filter is active", async () => {
    useBackupSettings.setState({
      settings: {
        ...DEFAULT_BACKUP_SETTINGS, autoBackup: true,
        filters: { ...DEFAULT_BACKUP_FILTERS, albumMode: "include", albumIds: ["A1"] },
      },
    });
    const dispose = startMediaChangeListener(0);
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls.at(-1)[0];
    cb({ insertedAssets: [{ id: "ph1", filename: "IMG_1.jpg", creationTime: 1, mediaType: "photo" }] });
    await new Promise((r) => setTimeout(r, 0));
    // The payload names assets but not their album. Guessing membership is how
    // a filter silently leaks, so the run takes the normal incremental scan
    // instead - that path goes through the album loop.
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    dispose();
  });

  it("falls back to a normal incremental run when any event in the burst lacks a payload", async () => {
    const dispose = startMediaChangeListener(0);
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls.at(-1)[0];
    cb({ insertedAssets: [{ id: "ph1", filename: "a.jpg", creationTime: 1, mediaType: "photo" }] });
    cb({}); // unknown change - must poison the burst
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    dispose();
  });
});

describe("wake-up wiring: every path settles before it plans", () => {
  beforeEach(() => {
    useBackupRun.setState({ phase: "idle", workspaceId: null, workspaceName: null, startedAt: null });
    mockNativePresent.value = true;
    for (const k of Object.keys(mockNativeListeners)) delete mockNativeListeners[k];
  });

  const settledBefore = (other: jest.Mock): boolean =>
    mockTransport.settleFinishedJobs.mock.invocationCallOrder[0] < other.mock.invocationCallOrder[0];

  it("launch: folds in what iOS finished while the app was dead, then reconciles the rows it lost", async () => {
    await settleBackgroundUploads();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalled();
    expect(mockTransport.reconcileQueuedRows).toHaveBeenCalled();
    // Order matters: reconcile treats "no native job" as lost, and the drain
    // inside the settle is what tells it which jobs have already reported.
    expect(settledBefore(mockTransport.reconcileQueuedRows)).toBe(true);
    // And then the files: a staged copy is only an orphan once reconcile has
    // decided that no row and no native job still owns it.
    expect(mockTransport.sweepStagedOrphans).toHaveBeenCalled();
    expect(mockTransport.reconcileQueuedRows.mock.invocationCallOrder[0])
      .toBeLessThan(mockTransport.sweepStagedOrphans.mock.invocationCallOrder[0]);
  });

  it("reads the saved workspace on a cold start, but never overwrites one already picked", async () => {
    // The reconcile sweeps a ledger per workspace, so a headless start has to
    // know which ones - nothing else in that process has read the selection.
    mockSecureMem.set("dosya.workspace", "w-saved");
    useWorkspaceStore.setState({ activeId: null, hydrated: false } as never);
    await settleBackgroundUploads();
    expect(useWorkspaceStore.getState().activeId).toBe("w-saved");

    // But a workspace picked seconds ago may not have reached the store on
    // disk yet: re-reading it there would put the user back on the old one.
    useWorkspaceStore.setState({ activeId: "w-just-picked", hydrated: false } as never);
    await settleBackgroundUploads();
    expect(useWorkspaceStore.getState().activeId).toBe("w-just-picked");
  });

  it("the periodic task settles before it scans and gives staging its own budget", async () => {
    await taskHandler();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalled();
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ auto: true, deadlineMs: expect.any(Number) }));
    expect(settledBefore(runBackup as jest.Mock)).toBe(true);
  });

  it("foregrounding settles before the catch-up run plans", async () => {
    const dispose = startAutoBackupTriggers();
    const onChange = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)?.[1] as (s: string) => void;
    onChange("active");
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalled();
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    expect(settledBefore(runBackup as jest.Mock)).toBe(true);
    dispose();
  });

  it("a finished job settles, tops up with a short deadline, and idles the run once the queue is empty", async () => {
    useBackupRun.setState({ phase: "uploading", workspaceId: "w1", workspaceName: "Personal" });
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();

    // Events are not buffered while the app is dead and may name a job that is
    // already cancelled, so the payload is never read: the drain inside
    // settleFinishedJobs is the only source of truth.
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledWith();
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ auto: true, deadlineMs: expect.any(Number) }));
    expect(settledBefore(runBackup as jest.Mock)).toBe(true);
    expect(useBackupRun.getState().phase).toBe("idle");
    dispose();
    expect(mockNativeSub.remove).toHaveBeenCalled();
  });

  it("settles nothing when the process is signed out", async () => {
    // The same gate runBackupIfAllowed applies: a settle registers finished
    // uploads with the API, and a headless slot after a sign-out has no session.
    (getAccessToken as jest.Mock).mockReturnValueOnce(null);
    await settleBackgroundUploads();
    expect(mockTransport.settleFinishedJobs).not.toHaveBeenCalled();
    expect(mockTransport.reconcileQueuedRows).not.toHaveBeenCalled();
  });

  it("leaves the run card up while an in-process backup is still uploading", async () => {
    // Nothing is queued natively, but a manual run (or a workspace the
    // transport cannot serve) is mid-flight in the upload store. Idling here
    // would leave a live run with no card.
    useBackupRun.setState({ phase: "uploading", workspaceId: "w1", workspaceName: "Personal" });
    useUploadStore.setState({
      items: [{ id: "bk_a_1", name: "a.jpg", uri: "u", size: 1, mime: "image/jpeg", folderId: null, workspaceId: "w1", status: "uploading", progress: 0.4 }],
    } as never);

    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();

    expect(useBackupRun.getState().phase).toBe("uploading");
    useUploadStore.setState({ items: [] } as never);
    dispose();
  });

  it("leaves the run card up while jobs are still queued with iOS", async () => {
    useBackupRun.setState({ phase: "uploading", workspaceId: "w1", workspaceName: "Personal" });
    mockTransport.queuedJobCount.mockResolvedValueOnce(3);
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    expect(useBackupRun.getState().phase).toBe("uploading");
    dispose();
  });

  it("publishes the OS queue's size to the run state on every finished job, down to zero", async () => {
    // The Backup screen and the drain check read this instead of polling the
    // native queue themselves, so there is one owner for "iOS still has work".
    useBackupRun.setState({ phase: "uploading", workspaceId: "w1", workspaceName: "Personal", backgroundJobs: 9 });
    mockTransport.queuedJobCount.mockResolvedValueOnce(3);
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    expect(useBackupRun.getState().backgroundJobs).toBe(3);
    expect(useBackupRun.getState().phase).toBe("uploading");

    mockTransport.queuedJobCount.mockResolvedValueOnce(0);
    mockNativeListeners.onJobFinished({ jobId: "j2", ok: true });
    await __settleIdle();
    expect(useBackupRun.getState().backgroundJobs).toBe(0);
    expect(useBackupRun.getState().phase).toBe("idle");
    dispose();
  });

  it("never settles twice at once, however closely the events arrive", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    mockTransport.settleFinishedJobs.mockImplementationOnce(async () => { await gate; return { uploaded: 0, requeued: 0 }; });
    const dispose = startBackgroundUploadEvents();

    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    mockNativeListeners.onJobFinished({ jobId: "j2", ok: true });
    // A macrotask, not one microtask: the wake reads the window's identity
    // from the native side before it settles.
    await new Promise((r) => setTimeout(r, 0));
    // The second event waits: two drains in parallel would split one batch of
    // results across two complete-direct calls.
    let firstCalls = 0;
    try {
      firstCalls = mockTransport.settleFinishedJobs.mock.calls.length;
    } finally {
      // Whatever the assertion below says, the gate must open or every later
      // settle in this file waits on it.
      release();
    }
    expect(firstCalls).toBe(1);
    await __settleIdle();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("subscribes to nothing on Android, where the native module does not exist", () => {
    mockNativePresent.value = false;
    const dispose = startBackgroundUploadEvents();
    expect(mockNative.addListener).not.toHaveBeenCalled();
    dispose(); // must not throw
  });

  it("is a no-op on Android: nothing was ever handed to the OS to settle", async () => {
    mockNativePresent.value = false;
    const dispose = startAutoBackupTriggers();
    const onChange = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)?.[1] as (s: string) => void;
    onChange("active");
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));

    expect(mockTransport.settleFinishedJobs).not.toHaveBeenCalled();
    expect(mockTransport.reconcileQueuedRows).not.toHaveBeenCalled();
    // The catch-up run itself is unchanged: Android keeps its in-process engine.
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
    dispose();
  });

  it("the session triggers own the job-event subscription and let go of it", () => {
    const dispose = startAutoBackupTriggers();
    expect(mockNative.addListener).toHaveBeenCalledWith("onJobFinished", expect.any(Function));
    dispose();
    expect(mockNativeSub.remove).toHaveBeenCalled();
  });
});

describe("background relaunch window", () => {
  // iOS relaunches a closed app when its uploads finish and suspends it again
  // once the app says it is done. The native side holds that window open
  // until JS calls finishRelaunch; these are the JS halves.
  const realState = AppState.currentState;
  beforeEach(() => {
    mockNativePresent.value = true;
    mockNative.finishRelaunch = jest.fn(async () => {});
    delete mockNative.relaunchWindowRemainingMs;
    for (const k of Object.keys(mockNativeListeners)) delete mockNativeListeners[k];
  });
  afterEach(() => { (AppState as { currentState: string }).currentState = realState; });

  it("a finished-upload event releases the window only after the next batch was queued", async () => {
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ auto: true, deadlineMs: expect.any(Number) }));
    expect(mockNative.finishRelaunch).toHaveBeenCalledTimes(1);
    expect((runBackup as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(mockNative.finishRelaunch!.mock.invocationCallOrder[0]);
    dispose();
  });

  it("releases the window even when the top-up throws, so iOS is not left waiting out the cap", async () => {
    (runBackup as jest.Mock).mockRejectedValueOnce(new Error("network"));
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("a launch into the background stages against a short deadline, then releases the window", async () => {
    // Cold relaunch: the job events fired before any listener existed, so this
    // pass is the only one that queues the next batch.
    (AppState as { currentState: string }).currentState = "background";
    const before = Date.now();
    await runLaunchBackup();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalled();
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number };
    expect(opts.deadlineMs).toBeGreaterThanOrEqual(before + 15_000);
    expect(opts.deadlineMs).toBeLessThanOrEqual(Date.now() + 15_000);
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).toHaveBeenCalledTimes(1);
    // The report is written before iOS may suspend the app.
    expect(mockReportWake.mock.invocationCallOrder[0]).toBeLessThan(mockNative.finishRelaunch!.mock.invocationCallOrder[0]);
  });

  it("a launch into the foreground runs the open-ended catch-up as before", async () => {
    (AppState as { currentState: string }).currentState = "active";
    await runLaunchBackup();
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
  });

  it("the periodic slot waits for a launch pass in flight, then stages with its own budget", async () => {
    // Cold start for a processing slot runs both. The launch pass stages for
    // 15 s; if the slot's run found it in flight it would return at once and
    // waste the rest of the slot.
    (AppState as { currentState: string }).currentState = "background";
    let releaseFirst!: () => void;
    (runBackup as jest.Mock).mockImplementationOnce(() => new Promise((r) => {
      releaseFirst = () => r({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0 });
    }));
    const launch = runLaunchBackup();
    await new Promise((r) => setTimeout(r, 0));
    const slotStart = Date.now();
    const slot = taskHandler();
    await new Promise((r) => setTimeout(r, 0));
    expect(runBackup).toHaveBeenCalledTimes(1); // the slot is waiting, not racing
    releaseFirst();
    await launch;
    await slot;
    expect(runBackup).toHaveBeenCalledTimes(2);
    const slotOpts = (runBackup as jest.Mock).mock.calls[1][2] as { deadlineMs: number };
    expect(slotOpts.deadlineMs).toBeGreaterThanOrEqual(slotStart + 120_000);
  });

  it("keeps the window open while ANY path is still working: a job event during the launch pass does not release it", async () => {
    // The event's run finds the launch pass's run in flight and returns at
    // once; releasing then would suspend the app mid-staging.
    (AppState as { currentState: string }).currentState = "background";
    let finishLaunchRun!: () => void;
    (runBackup as jest.Mock).mockImplementationOnce(() => new Promise((r) => {
      finishLaunchRun = () => r({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0 });
    }));
    const dispose = startBackgroundUploadEvents();
    const launch = runLaunchBackup();
    await new Promise((r) => setTimeout(r, 0));
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).not.toHaveBeenCalled();
    finishLaunchRun();
    await launch;
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("does not release while a run someone else started is still in flight (a warm relaunch resuming it)", async () => {
    const { whenRunIdle } = jest.requireMock("./orchestrator") as { whenRunIdle: jest.Mock };
    let runIdle!: () => void;
    whenRunIdle.mockImplementationOnce(() => new Promise<void>((r) => { runIdle = r; }));
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).not.toHaveBeenCalled();
    runIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("sizes the staging deadline from what is left of the window, minus room for init-batch and enqueue", async () => {
    // 12 s left: boot and the settle already spent the rest. 12 - 8 = 4 s.
    (AppState as { currentState: string }).currentState = "background";
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => 12_000);
    const before = Date.now();
    await runLaunchBackup();
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number };
    expect(opts.deadlineMs).toBeGreaterThanOrEqual(before + 4_000);
    expect(opts.deadlineMs).toBeLessThanOrEqual(Date.now() + 4_000);
  });

  it("stages nothing when the window has no room left after the margin", async () => {
    (AppState as { currentState: string }).currentState = "background";
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => 3_000);
    await runLaunchBackup();
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number };
    expect(opts.deadlineMs).toBeLessThanOrEqual(Date.now());
  });

  it("uses the plain budget when no window is open (the native side answers -1)", async () => {
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => -1);
    const dispose = startBackgroundUploadEvents();
    const before = Date.now();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number };
    expect(opts.deadlineMs).toBeGreaterThanOrEqual(before + 20_000);
    dispose();
  });

  it("treats an inactive app (Face ID, Control Center, a call) as foreground: no deadline", async () => {
    (AppState as { currentState: string }).currentState = "inactive";
    await runLaunchBackup();
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, { auto: true });
  });

  it("runs on a native binary older than this bundle, which has no finishRelaunch", async () => {
    delete mockNative.finishRelaunch;
    (AppState as { currentState: string }).currentState = "background";
    await expect(runLaunchBackup()).resolves.toBeUndefined();
    expect(runBackup).toHaveBeenCalled();
  });
});

describe("multi-destination auto runs", () => {
  it("backs up every configured destination sequentially", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, destinationIds: ["wA", "wB"] },
    });
    expect(await runBackupIfAllowed()).toBe("ran");
    expect((runBackup as jest.Mock).mock.calls.map((c) => c[0])).toEqual(["wA", "wB"]);
  });

  it("stops rolling into the next workspace when a fatal block engages mid-set", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, destinationIds: ["wA", "wB"] },
    });
    (runBackup as jest.Mock).mockImplementationOnce(async () => {
      useUploadBlock.setState({ reason: "Storage limit reached." });
      return { scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0 };
    });
    await runBackupIfAllowed();
    expect((runBackup as jest.Mock).mock.calls.map((c) => c[0])).toEqual(["wA"]);
    useUploadBlock.setState({ reason: null });
  });
});

describe("one settle and one plan per relaunch window", () => {
  const realState = AppState.currentState;
  beforeEach(() => {
    mockNativePresent.value = true;
    mockNative.finishRelaunch = jest.fn(async () => {});
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => 12_000);
    mockNative.relaunchWindowOpenedAt = jest.fn(async () => 1_700_000_000_000);
    for (const k of Object.keys(mockNativeListeners)) delete mockNativeListeners[k];
    useBackupRun.setState({ phase: "uploading", workspaceId: "w1", workspaceName: "Personal" });
  });
  afterEach(() => {
    delete mockNative.relaunchWindowRemainingMs;
    delete mockNative.relaunchWindowOpenedAt;
    (AppState as { currentState: string }).currentState = realState;
  });

  it("five job events in one window settle once and plan once, with the deadline from what is left of the window", async () => {
    // The native queue is still well above half its bound, so later events
    // have nothing to add.
    mockTransport.queuedJobCount.mockResolvedValue(150);
    const dispose = startBackgroundUploadEvents();
    const before = Date.now();
    for (let i = 0; i < 5; i++) mockNativeListeners.onJobFinished({ jobId: `j${i}`, ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));

    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(1);
    expect(runBackup).toHaveBeenCalledTimes(1);
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number; settled?: boolean; window?: string; deadline?: { deadlineMs: number } };
    // 12 s left minus the 8 s margin for init-batch and enqueue.
    expect(opts.deadlineMs).toBeGreaterThanOrEqual(before + 4_000);
    expect(opts.deadlineMs).toBeLessThanOrEqual(Date.now() + 4_000);
    // The run is told the wake already settled, and reads the deadline live.
    expect(opts.settled).toBe(true);
    expect(opts.window).toBe("relaunch");
    expect(opts.deadline?.deadlineMs).toBe(opts.deadlineMs);
    // And when the window closes for good, for the planner's abort.
    const hardEnd = (opts.deadline as { hardEndMs?: number }).hardEndMs ?? 0;
    expect(hardEnd).toBeGreaterThanOrEqual(before + 12_000);
    expect(hardEnd).toBeLessThanOrEqual(Date.now() + 12_000);
    // Each event still refreshes the queue count the Backup screen shows.
    expect(mockTransport.queuedJobCount).toHaveBeenCalled();
    dispose();
  });

  it("plans again within the window only once the native queue has run low", async () => {
    mockTransport.queuedJobCount.mockResolvedValue(150);
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    mockTransport.queuedJobCount.mockResolvedValue(40); // under half of 200
    mockNativeListeners.onJobFinished({ jobId: "j2", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));

    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(1);
    expect(runBackup).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("a new window (a new opened-at) settles and plans again, and moves the live deadline", async () => {
    mockTransport.queuedJobCount.mockResolvedValue(150);
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    const first = (runBackup as jest.Mock).mock.calls[0][2] as { deadline: { deadlineMs: number } };
    const firstDeadline = first.deadline.deadlineMs;

    mockNative.relaunchWindowOpenedAt = jest.fn(async () => 1_700_000_030_000);
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => 24_000);
    mockNativeListeners.onJobFinished({ jobId: "j2", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));

    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(2);
    expect(runBackup).toHaveBeenCalledTimes(2);
    // One holder for the life of the process: a plan frozen in the first
    // window and resumed now reads the new window's deadline.
    const second = (runBackup as jest.Mock).mock.calls[1][2] as { deadline: { deadlineMs: number } };
    expect(second.deadline).toBe(first.deadline);
    expect(second.deadline.deadlineMs).toBeGreaterThan(firstDeadline);
    dispose();
  });

  it("without a window identity (an older binary) every event is its own window, as before", async () => {
    delete mockNative.relaunchWindowOpenedAt;
    delete mockNative.relaunchWindowRemainingMs;
    mockTransport.queuedJobCount.mockResolvedValue(150);
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    mockNativeListeners.onJobFinished({ jobId: "j2", ok: true });
    await __settleIdle();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(2);
    expect(runBackup).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("a cold relaunch's launch pass is the window's settle and plan; an event during it coalesces", async () => {
    (AppState as { currentState: string }).currentState = "background";
    mockTransport.queuedJobCount.mockResolvedValue(150);
    let finishLaunchRun!: () => void;
    (runBackup as jest.Mock).mockImplementationOnce(() => new Promise((r) => {
      finishLaunchRun = () => r({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0 });
    }));
    const dispose = startBackgroundUploadEvents();
    const launch = runLaunchBackup();
    await new Promise((r) => setTimeout(r, 0));
    // The job event that woke us fires again while the launch pass is still
    // planning: same window, nothing more to settle or plan.
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    finishLaunchRun();
    await launch;
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(1);
    expect(runBackup).toHaveBeenCalledTimes(1);
    // One window, one report. A cold relaunch is a relaunch, whichever path planned in it.
    expect(mockReportWake).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "relaunch", outcome: "ran" }));
    dispose();
  });

  it("releasing the window closes its bookkeeping: the next event in a fresh window settles again", async () => {
    mockTransport.queuedJobCount.mockResolvedValue(150);
    const dispose = startBackgroundUploadEvents();
    mockNativeListeners.onJobFinished({ jobId: "j1", ok: true });
    await __settleIdle();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockNative.finishRelaunch).toHaveBeenCalledTimes(1);
    mockNativeListeners.onJobFinished({ jobId: "j2", ok: true });
    await __settleIdle();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(2);
    dispose();
  });
});

describe("the media-change listener", () => {
  it("swallows a thrown run instead of leaving an unhandled rejection", async () => {
    (runBackup as jest.Mock).mockRejectedValueOnce(new Error("library unavailable"));
    const dispose = startMediaChangeListener(0);
    const cb = (MediaLibrary.addListener as jest.Mock).mock.calls.at(-1)[0];
    const unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    try {
      cb({});
      await new Promise((r) => setTimeout(r, 10));
      expect(runBackup).toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      dispose();
    }
  });
});

describe("the Android worker handler", () => {
  const originalOS = Platform.OS;
  beforeEach(() => {
    (Platform as unknown as { OS: string }).OS = "android";
    mockNativePresent.value = false;
  });
  afterEach(() => {
    (Platform as unknown as { OS: string }).OS = originalOS;
    mockNativePresent.value = true;
  });

  it("on a charger: runs with an 8.5-minute deadline, then waits for the pump to drain to that deadline", async () => {
    mockBattery.state = 2;
    const start = Date.now();
    await taskHandler();
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number; window?: string };
    expect(opts.deadlineMs).toBeGreaterThanOrEqual(start + WORKER_BUDGET_CHARGING_MS);
    expect(opts.deadlineMs).toBeLessThanOrEqual(Date.now() + WORKER_BUDGET_CHARGING_MS);
    expect(opts.window).toBe("worker");
    expect(mockDrainPump).toHaveBeenCalledWith(opts.deadlineMs);
    expect((runBackup as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(mockDrainPump.mock.invocationCallOrder[0]);
    // Whatever the pump had not started goes back to the ledger, uncharged.
    expect(dropUnstartedBackupItems).toHaveBeenCalled();
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "worker", outcome: "ran" }));
  });

  it("on battery: a 4-minute deadline", async () => {
    mockBattery.state = 1;
    const start = Date.now();
    await taskHandler();
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { deadlineMs: number };
    expect(opts.deadlineMs).toBeGreaterThanOrEqual(start + WORKER_BUDGET_BATTERY_MS);
    expect(opts.deadlineMs).toBeLessThanOrEqual(Date.now() + WORKER_BUDGET_BATTERY_MS);
  });

  it("reports the window as cut at the deadline when items had to be dropped", async () => {
    (dropUnstartedBackupItems as jest.Mock).mockReturnValueOnce(3);
    await taskHandler();
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "worker", outcome: "deadline" }));
  });

  it("does not wait on the pump when the pass did not run", async () => {
    mockHydrateForBackground.mockResolvedValueOnce("locked");
    await taskHandler();
    expect(runBackup).not.toHaveBeenCalled();
    expect(mockDrainPump).not.toHaveBeenCalled();
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ outcome: "skipped-locked" }));
  });
});

describe("one report per window, and what it says", () => {
  const realState = AppState.currentState;
  const setState = (s: string) => { (AppState as { currentState: string }).currentState = s; };
  const fire = (n = 1) => { for (let i = 0; i < n; i += 1) mockNativeListeners.onJobFinished({ jobId: `j${i}`, ok: true }); };
  const idle = async () => { await __settleIdle(); await new Promise((r) => setTimeout(r, 0)); };
  let dispose = () => {};
  beforeEach(() => {
    mockNativePresent.value = true;
    mockNative.finishRelaunch = jest.fn(async () => {});
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => 12_000);
    mockNative.relaunchWindowOpenedAt = jest.fn(async () => 1_700_000_000_000);
    mockTransport.queuedJobCount.mockResolvedValue(150);
    setState("background");
    dispose = startBackgroundUploadEvents();
  });
  afterEach(async () => {
    await idle();
    dispose();
    delete mockNative.relaunchWindowRemainingMs;
    delete mockNative.relaunchWindowOpenedAt;
    mockTransport.queuedJobCount.mockResolvedValue(0);
    setState(realState);
  });

  it("five events write one report, with what the run planned, handed over and spent exporting", async () => {
    mockTransport.settleFinishedJobs.mockResolvedValueOnce({ uploaded: 6, requeued: 2 });
    (runBackup as jest.Mock).mockResolvedValueOnce({ scanned: 0, enqueued: 9, deduped: 1, largeUploaded: 0, largeFailed: 0, planned: 11, stagingMs: 7_200 });
    fire(5);
    await idle();
    expect(mockReportWake.mock.calls).toEqual([[{
      windowKind: "relaunch", windowMs: 12_000, settled: 6, planned: 11, queued: 9, stagingMs: 7_200, outcome: "ran",
    }]]);
  });

  it("settles again for jobs that finished after the first read, once, at the last event", async () => {
    mockTransport.settleFinishedJobs.mockResolvedValueOnce({ uploaded: 1, requeued: 0 }).mockResolvedValueOnce({ uploaded: 4, requeued: 0 });
    mockTransport.hasUnsettledResults.mockResolvedValueOnce(true);
    fire(5);
    await idle();
    expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(2);
    expect(mockTransport.hasUnsettledResults).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledTimes(1);
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ settled: 5 }));
  });

  it("a run that threw is reported as failed", async () => {
    (runBackup as jest.Mock).mockRejectedValueOnce(new Error("database is locked"));
    fire();
    await idle();
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
  });

  it("a settle that could not run is left to the run and to the next event, not marked done", async () => {
    mockTransport.settleFinishedJobs.mockRejectedValueOnce(new Error("database is locked"));
    fire();
    await idle();
    expect((runBackup as jest.Mock).mock.calls[0][2]).not.toHaveProperty("settled");
  });

  it("reads the session before settling, in a process where nothing else has", async () => {
    let signedIn = false;
    mockHydrateForBackground.mockImplementation(async () => { signedIn = true; return "ready"; });
    (getAccessToken as jest.Mock).mockImplementation(() => (signedIn ? "dosm_tok" : null));
    try {
      await taskHandler();
      expect(mockTransport.settleFinishedJobs).toHaveBeenCalledTimes(1);
    } finally {
      (getAccessToken as jest.Mock).mockImplementation(() => "dosm_tok");
    }
  });

  it("with the app on the screen and no window, a job event obeys the policy, reports nothing and leaves the pump open", async () => {
    setState("active");
    mockNative.relaunchWindowRemainingMs = jest.fn(async () => -1);
    mockNative.relaunchWindowOpenedAt = jest.fn(async () => 0);
    fire();
    await idle();
    const opts = (runBackup as jest.Mock).mock.calls[0][2] as { window?: string; settled?: boolean };
    expect(opts.window).toBeUndefined();
    expect(opts.settled).toBe(true);
    expect(mockSetPumpDeadline).toHaveBeenCalledWith(null);
    expect(mockReportWake).not.toHaveBeenCalled();

    // A charger hold ends it, as it does any other foreground pass.
    (runBackup as jest.Mock).mockClear();
    (shouldRunBackup as jest.Mock).mockReturnValueOnce({ ok: false, reason: "waiting-for-charger" });
    fire();
    await idle();
    expect(runBackup).not.toHaveBeenCalled();
  });

  it("a destination the transport cannot serve drains the pump to the window's deadline, then lets go of the rest", async () => {
    (runBackup as jest.Mock).mockImplementationOnce(async () => {
      useUploadStore.setState({ items: [{ id: "bk_x_1", status: "queued" }] } as never);
      return { scanned: 0, enqueued: 1, deduped: 0, largeUploaded: 0, largeFailed: 0 };
    });
    try {
      fire();
      await idle();
      expect(mockDrainPump).toHaveBeenCalledWith(expect.any(Number));
      expect(dropUnstartedBackupItems).toHaveBeenCalledTimes(1);
    } finally {
      useUploadStore.setState({ items: [] });
    }
  });
});

describe("a headless start with no destinations saved", () => {
  it("backs up to the workspace the user was on, read from the keychain", async () => {
    mockSecureMem.set("dosya.workspace", "w_saved");
    useWorkspaceStore.setState({ activeId: null, hydrated: false });
    mockNativePresent.value = false; // nothing else on this path reads it
    try {
      expect(await runBackupIfAllowed()).toBe("ran");
      expect((runBackup as jest.Mock).mock.calls[0][0]).toBe("w_saved");
    } finally {
      mockNativePresent.value = true;
    }
  });
});

describe("the periodic task and a launch pass that will not end", () => {
  it("gives up at its own deadline, leaves that run's queue alone and says it was busy", async () => {
    let end!: () => void;
    (runBackup as jest.Mock).mockImplementationOnce(() => new Promise((r) => { end = () => r({ scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0 }); }));
    const real = AppState.currentState;
    (AppState as { currentState: string }).currentState = "active";
    const launch = runLaunchBackup();
    await new Promise((r) => setTimeout(r, 0));
    const realSetTimeout = global.setTimeout;
    // The slot's two minutes, at once.
    const spy = jest.spyOn(global, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => realSetTimeout(fn, (ms ?? 0) > 60_000 ? 0 : ms)) as never);
    try {
      expect(await taskHandler()).toBe(1);
    } finally {
      spy.mockRestore();
      end();
      await launch;
      (AppState as { currentState: string }).currentState = real;
    }
    expect(runBackup).toHaveBeenCalledTimes(1);
    expect(mockDrainPump).not.toHaveBeenCalled();
    expect(dropUnstartedBackupItems).not.toHaveBeenCalled();
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ outcome: "skipped-busy" }));
  });
});

describe("the iOS processing slot", () => {
  it("tells the run it already settled, so the run does not settle a second time, and reports what it settled", async () => {
    mockTransport.settleFinishedJobs.mockResolvedValueOnce({ uploaded: 4, requeued: 1 });
    await taskHandler();
    expect(runBackup).toHaveBeenCalledWith("w1", undefined, expect.objectContaining({ settled: true, window: "processing" }));
    expect(mockReportWake).toHaveBeenCalledWith(expect.objectContaining({ windowKind: "processing", settled: 4, outcome: "ran" }));
  });
});

describe("headless language", () => {
  it("boots the language before the periodic task does any work", async () => {
    // No React tree exists when the OS wakes this task; a notification it posts
    // must already be in the chosen language.
    const ensure = jest.spyOn(i18n, "ensureI18n");
    await taskHandler();
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(runBackup).toHaveBeenCalled();
    expect(ensure.mock.invocationCallOrder[0]).toBeLessThan((runBackup as jest.Mock).mock.invocationCallOrder[0]);
    ensure.mockRestore();
  });
});
describe("what Android's worker runs on without the app", () => {
  it("is brought up to date by a launch in front, and goes with the session", async () => {
    await runLaunchBackup();
    expect(mockWorkerLink.sync).toHaveBeenCalledTimes(1);
    const dispose = startAutoBackupTriggers();
    for (const hook of mockBeforeSignOut) await hook();
    expect(mockWorkerLink.forget).toHaveBeenCalledTimes(1);
    dispose();
    expect(mockWorkerLink.stopWatching).toHaveBeenCalledTimes(1);
  });
});

describe("the photo library's own uploads", () => {
  it("are looked at on a launch in front and once a day on return, not in a relaunch's few seconds", async () => {
    const state = Object.getOwnPropertyDescriptor(AppState, "currentState");
    try {
      Object.defineProperty(AppState, "currentState", { value: "background", configurable: true });
      await runLaunchBackup();
      expect(mockHostUpload.sync).not.toHaveBeenCalled();
      Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
      await runLaunchBackup();
      expect(mockHostUpload.sync).toHaveBeenCalledTimes(1);
    } finally {
      if (state) Object.defineProperty(AppState, "currentState", state);
    }
    const dispose = startAutoBackupTriggers();
    const onChange = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)![1] as (s: string) => void;
    onChange("background");
    expect(mockHostUpload.daily).not.toHaveBeenCalled();
    onChange("active");
    expect(mockHostUpload.daily).toHaveBeenCalledTimes(1);
    dispose();
    await __settleIdle();
  });

  it("end with the session: their token is revoked before it is dropped", async () => {
    const dispose = startAutoBackupTriggers();
    for (const hook of mockBeforeSignOut) await hook();
    expect(mockHostUpload.signOut).toHaveBeenCalledTimes(1);
    dispose();
    expect(mockBeforeSignOut.size).toBe(0);
    expect(mockHostUpload.stopWatching).toHaveBeenCalledTimes(1);
  });
});
