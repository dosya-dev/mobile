/**
 * Android's own worker over a day: the TypeScript half of the module, the
 * window handling in background.ts, the upload store, the wake report and the
 * run history are the real ones. The native half is a stand-in that follows
 * BackupWorker.kt: it buffers a window until JS listens, keeps work that is
 * enqueued, and enqueues the next run itself. What only the native side decides
 * (constraints, skipping while the app is in front) is not covered here; the
 * window with the real engine behind it is in realEngine.test.ts.
 */
const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn(async () => true) }));
jest.mock("expo-background-task", () => ({
  registerTaskAsync: jest.fn(async () => {}), unregisterTaskAsync: jest.fn(async () => {}), BackgroundTaskResult: { Success: 1, Failed: 2 },
}));
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => ({ remove: jest.fn() })), MediaType: { photo: "photo", video: "video" } }));
jest.mock("expo-battery", () => ({ BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 }, getBatteryStateAsync: jest.fn(async () => 2) }));
const mockKeychain = new Map<string, string>();
jest.mock("@/lib/keychain", () => ({
  getItem: jest.fn(async (k: string) => mockKeychain.get(k) ?? null),
  setItem: jest.fn(async (k: string, v: string) => { mockKeychain.set(k, v); }),
  deleteItem: jest.fn(async (k: string) => { mockKeychain.delete(k); }),
}));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "dosm_tok", useAuthStore: { getState: () => ({ hydrateForBackground: async () => "ready" }) } }));
jest.mock("./completion", () => ({ whenCompletionsRecorded: async () => {} }));
jest.mock("./policy", () => ({
  readPolicyInputs: jest.fn(async () => ({ connected: true, onWifi: true, charging: true, batteryPercent: 90 })),
  shouldRunBackup: () => ({ ok: true }),
}));
jest.mock("./reminders", () => ({ syncBackupReminders: async () => { mockSteps.push("reminders"); } }));

/** What happened, in order. */
const mockSteps: string[] = [];
/** The photos not backed up yet. The run hands them to the pump, which sends them. */
const mockLibrary = { left: [] as string[], runMs: 0 };
jest.mock("./orchestrator", () => ({
  whenRunIdle: async () => {}, isManuallyStopped: () => false, clearManualStop: () => {}, dropUnstartedBackupItems: () => 0,
  runBackup: async (_ws: string, _name: unknown, opts: { window?: string }) => {
    mockSteps.push(`run:${opts.window}`);
    if (mockLibrary.runMs) await new Promise((r) => setTimeout(r, mockLibrary.runMs));
    const taken = mockLibrary.left.splice(0, 2);
    mockUploads().setState({ items: taken.map((id) => ({ id: `bk_${id}`, name: id, status: "uploading" })) as never });
    return { scanned: taken.length, enqueued: taken.length, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0, planned: taken.length, stagingMs: 1 };
  },
}));
jest.mock("@/upload/controller", () => ({
  drainPump: async () => {
    if (mockSteps[mockSteps.length - 1] !== "drain") mockSteps.push("drain");
    const { items } = mockUploads().getState();
    mockUploads().setState({ items: items.map((i) => ({ ...i, status: "done", fileId: `file_${i.id}` })) as never });
  },
  setBackupPumpDeadline: jest.fn(), closeBackupPumpWindow: jest.fn(), setBackupForegroundSession: jest.fn(),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mockUploads = () => (require("@/upload/store") as typeof import("@/upload/store")).useUploadStore;

/** BackupWorker.kt, BackupWindows.kt and BackupSchedule.kt in small. */
const mockAndroid = {
  saved: null as null | { requiresCharging: boolean; requiresUnmetered: boolean; requiresBatteryNotLow: boolean },
  enqueued: false,
  mediaArmed: false,
  jsScheduled: 0,
  jsArmed: 0,
  listener: null as null | ((e: unknown) => void),
  buffered: null as unknown,
  open: false,
  /** How each window ended, in the words JS gave. */
  answers: [] as string[],
  windowsSeen: 0,
  onDone: () => {},

  /** WorkManager runs the work. Resolves when the run is over. */
  async run(source: "periodic" | "media" | "boot"): Promise<"off" | "window"> {
    if (!this.saved) return "off";
    this.enqueued = false;
    if (source === "media") this.mediaArmed = false;
    const now = Date.now();
    const event = { openedAt: now, deadlineMs: now + 8.5 * 60_000, charging: true, source };
    this.open = true;
    const ended = new Promise<void>((resolve) => { this.onDone = resolve; });
    if (this.listener) this.listener(event); else this.buffered = event;
    await ended;
    if (this.saved) { this.enqueued = true; this.mediaArmed = true; }
    return "window";
  },
  native: {
    scheduleWorker: async (o: { requiresCharging: boolean; requiresUnmetered: boolean; requiresBatteryNotLow: boolean }) => {
      mockSteps.push("schedule");
      mockAndroid.jsScheduled += 1;
      mockAndroid.saved = { requiresCharging: o.requiresCharging, requiresUnmetered: o.requiresUnmetered, requiresBatteryNotLow: o.requiresBatteryNotLow };
      mockAndroid.enqueued = true;
      return true;
    },
    cancelWorker: async () => { mockAndroid.saved = null; mockAndroid.enqueued = false; mockAndroid.mediaArmed = false; },
    armMediaTrigger: async () => { mockSteps.push("arm"); mockAndroid.jsArmed += 1; mockAndroid.mediaArmed = mockAndroid.saved !== null; return mockAndroid.mediaArmed; },
    workerWindowRemainingMs: () => (mockAndroid.open ? 60_000 : -1),
    workerWindowDone: (result: string) => {
      mockSteps.push("done");
      mockAndroid.answers.push(result);
      mockAndroid.open = false;
      mockAndroid.onDone();
    },
    addListener: (event: string, fn: (e: unknown) => void) => {
      if (event !== "onWorkerWindow") throw new Error(`unknown event ${event}`);
      mockAndroid.listener = (e) => { mockAndroid.windowsSeen += 1; fn(e); };
      if (mockAndroid.buffered) { const e = mockAndroid.buffered; mockAndroid.buffered = null; mockAndroid.listener(e); }
      return { remove() {} };
    },
    start: () => false, update: () => {}, stop: () => {},
  },
};
jest.mock("expo-modules-core", () => {
  const actual = jest.requireActual("expo-modules-core");
  const optional = (name: string): unknown => (name === "DosyaBackupService" ? mockAndroid.native : null);
  return new Proxy(actual, { get: (t, key) => (key === "requireOptionalNativeModule" ? optional : t[key]) });
});

import { Platform } from "react-native";
import { memoryDatabase } from "./testing/memorySqlite";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "./settings";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { getBackupHistory } from "./history";

const os = Platform.OS;
beforeAll(() => {
  mockDb.current = memoryDatabase();
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }, hydrated: true });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
});
afterAll(() => { Object.defineProperty(Platform, "OS", { value: os, configurable: true }); });
beforeEach(() => { mockSteps.length = 0; mockAndroid.answers = []; mockAndroid.jsScheduled = 0; mockAndroid.jsArmed = 0; mockAndroid.windowsSeen = 0; });

const boot = (): typeof import("./background") => {
  // As the headless host does: the bundle is evaluated after the window opened.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("./background") as typeof import("./background");
};

it("a cold start: the window waits for the bundle, runs, drains, asks for the next one and is given back once", async () => {
  mockLibrary.left = ["a", "b", "c", "d", "e"];
  mockAndroid.saved = { requiresCharging: true, requiresUnmetered: true, requiresBatteryNotLow: true };
  const over = mockAndroid.run("periodic");
  expect(mockAndroid.windowsSeen).toBe(0);
  boot();
  expect(await over).toBe("window");
  expect(mockSteps).toEqual(["run:worker", "drain", "schedule", "arm", "reminders", "done"]);
  expect(mockAndroid.answers).toEqual(["ok"]);
  expect([mockAndroid.jsScheduled, mockAndroid.jsArmed]).toEqual([1, 1]);
  expect([mockAndroid.enqueued, mockAndroid.mediaArmed]).toEqual([true, true]);
  expect((await getBackupHistory())[0]).toMatchObject({ platform: "android", window_kind: "worker", settled: 2, queued: 2, outcome: "ran" });
});

it("run after run, by the clock or by new photos, until nothing is left", async () => {
  expect(await mockAndroid.run("media")).toBe("window");
  expect(await mockAndroid.run("periodic")).toBe("window");
  expect(mockLibrary.left).toEqual([]);
  expect(await mockAndroid.run("boot")).toBe("window");
  expect(mockAndroid.answers).toEqual(["ok", "ok", "ok"]);
  const wakes = (await getBackupHistory()).filter((r) => r.window_kind === "worker");
  expect(wakes).toHaveLength(4);
  expect(wakes.reduce((n, r) => n + (r.settled ?? 0), 0)).toBe(5);
});

it("Android stops the worker in the middle of a run: the window is answered once, and what the run does later changes nothing", async () => {
  mockLibrary.runMs = 2_500;
  try {
    const over = mockAndroid.run("periodic");
    await new Promise((r) => setTimeout(r, 50));
    mockAndroid.open = false;
    await over;
    expect(mockAndroid.answers).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 1_500));
    expect(mockAndroid.answers).toHaveLength(1);
  } finally {
    mockLibrary.runMs = 0;
  }
});

it("a worker that still comes after backup was turned off ends at once and is not enqueued again", async () => {
  // Off without this process hearing of it, as after a restored settings store.
  mockAndroid.saved = null;
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: false } });
  await new Promise((r) => setTimeout(r, 10));
  mockSteps.length = 0;
  mockAndroid.saved = { requiresCharging: true, requiresUnmetered: true, requiresBatteryNotLow: true };
  expect(await mockAndroid.run("periodic")).toBe("window");
  expect(mockSteps.filter((s) => s.startsWith("run") || s === "schedule")).toEqual([]);
  expect(mockAndroid.answers).toEqual(["ok"]);
  expect([mockAndroid.saved, mockAndroid.enqueued]).toEqual([null, false]);
  expect(await mockAndroid.run("periodic")).toBe("off");
});
