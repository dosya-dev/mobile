/**
 * Android's own worker over a day: the TypeScript half of the module, the
 * window handling in background.ts, the upload store, the wake report and the
 * run history are the real ones. The native half is a stand-in that follows
 * BackupWorker.kt: it buffers a window until JS listens, keeps work that is
 * enqueued, and enqueues the next run itself. What only the native side decides
 * (constraints, skipping while the app is in front) is not covered here; the
 * window with the real engine behind it is in realEngine.test.ts.
 *
 * The second half gives the native side its own pass over the same ledger,
 * with the statements it uses (testing/workerStatements.json), before it
 * decides whether to load JS at all.
 */
const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => { if (mockAndroid.nativeOpen) mockAndroid.openTogether += 1; return mockDb.current; }),
  defaultDatabaseDirectory: "/data/user/0/dev.dosya/files/SQLite",
}));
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
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "dosm_tok", useAuthStore: { getState: () => ({ hydrateForBackground: async () => "ready", user: { id: "u1" } }) } }));
const mockRequests: { path: string; body: Record<string, unknown> }[] = [];
jest.mock("@/api", () => ({
  ApiError: jest.requireActual("@/api/errors").ApiError, API_BASE_URL: "https://api.dosya.dev",
  apiRequest: async (path: string, o: { body: Record<string, unknown> }) => {
    mockRequests.push({ path, body: o?.body });
    return { ok: true, access_token: "dosm_w", refresh_token: "dosr_w", session_id: "mtk_w" };
  },
}));
jest.mock("./completion", () => ({ whenCompletionsRecorded: async () => {} }));
jest.mock("./policy", () => ({
  readPolicyInputs: jest.fn(async () => ({ connected: true, onWifi: true, charging: true, batteryPercent: 90 })),
  shouldRunBackup: () => ({ ok: true }),
}));
jest.mock("./reminders", () => ({ syncBackupReminders: async () => { mockSteps.push("reminders"); } }));

/** What happened, in order. */
const mockSteps: string[] = [];
/** The ledger rows the run sent. */
const mockSentByJs: string[] = [];
/** The photos not backed up yet. The run hands them to the pump, which sends them. */
const mockLibrary = { left: [] as string[], runMs: 0, fails: false };
jest.mock("./orchestrator", () => ({
  whenRunIdle: async () => {}, isManuallyStopped: () => false, clearManualStop: () => {}, dropUnstartedBackupItems: () => 0,
  runBackup: async (_ws: string, _name: unknown, opts: { window?: string }) => {
    mockSteps.push(`run:${opts.window}`);
    if (mockLibrary.fails) throw new Error("no");
    if (mockLibrary.runMs) await new Promise((r) => setTimeout(r, mockLibrary.runMs));
    const taken = mockLibrary.left.splice(0, 2);
    // What the ledger still owes goes too, picked the way the engine picks it.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ledger = require("./ledger") as typeof import("./ledger");
    for (const row of await ledger.listOwed("w1", 100, 5)) {
      mockSentByJs.push(row.local_id);
      await ledger.setStatus("w1", row.local_id, "uploaded", { remoteFileId: `js_${row.local_id}` });
      await ledger.markPairChecked("w1", row.local_id);
    }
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

  /** The rest is there only on a binary whose worker backs up by itself. */
  config: null as null | { workspaceId: string; session: unknown },
  handedOver: false,
  nativeOpen: false,
  /** How often JS opened the ledger while the native pass had it. */
  openTogether: 0,
  stopPass: false,
  passOver: Promise.resolve() as Promise<unknown>,
  /** What the server makes of each file; "uploaded" when not named. */
  verdicts: {} as Record<string, "deduped" | "wait" | "charge">,
  msPerFile: 0,
  /** Loads the bundle, as BackupHost does. */
  loadHost: () => {},

  sql(name: keyof typeof statements, ...args: (string | number | null)[]) {
    return mockDb.current!.db.prepare(statements[name] as string).run(...args).changes as number;
  },
  read<T>(name: keyof typeof statements, ...args: (string | number | null)[]): T[] {
    return mockDb.current!.db.prepare(statements[name] as string).all(...args) as T[];
  },
  state(key: string): string | null {
    return this.read<{ value: string }>("stateGet", key)[0]?.value ?? null;
  },

  /** Null: no pass. */
  async nativePass(): Promise<null | { report: Record<string, number>; jsDue: boolean }> {
    if (!this.config?.session || this.handedOver || this.listener) return null;
    this.nativeOpen = true;
    this.stopPass = false;
    const report = { uploaded: 0, deduped: 0, failed: 0, waited: 0, discovered: 0, ms: 5 };
    const ws = this.config.workspaceId;
    const now = Date.now();
    let over: (v?: unknown) => void = () => {};
    this.passOver = new Promise((r) => { over = r; });
    const picked = this.read<{ local_id: string; size: number }>("pick", ws, now, now);
    for (const r of picked) this.sql("lease", now + 20 * 60_000, ws, r.local_id, now);
    for (const { local_id: id, size } of picked) {
      if (this.msPerFile) await new Promise((r) => setTimeout(r, this.msPerFile));
      if (this.stopPass) break;
      const verdict = this.verdicts[id] ?? "uploaded";
      if (verdict === "wait") { this.sql("wait", "server_error", now + 900_000, "server_error", "HTTP 502", now, null, ws, id); report.waited += 1; }
      else if (verdict === "charge") { this.sql("charge", "Unreadable", "unreadable", ws, id); report.failed += 1; }
      else { if (!id.startsWith("motion")) this.sql("pairChecked", ws, id); this.sql("uploaded", `native_${id}`, `fp_${id}`, size, now, ws, id); report[verdict] += 1; }
    }
    this.sql("releaseAll");
    if (this.read<{ [k: string]: number }>("countForJs", ws, now).some((r) => Object.values(r)[0] > 0)) this.sql("stateSet", "android_js_requested", "1");
    this.sql("recordRun", `run_native_${now}_${this.passes += 1}`, null, report.uploaded, report.deduped, 0, report.failed, Math.floor(now / 1000), report.ms, report.uploaded, picked.length, 0, this.stopPass ? "stopped" : "ran");
    const idle = report.uploaded + report.deduped + report.failed + report.waited === 0;
    const left = Object.values(this.read<{ [k: string]: number }>("countPlannable", ws, now)[0])[0] > 0;
    const jsDue = (this.stopPass && left) || this.state("android_js_requested") === "1" || now - Number(this.state("android_js_last_window_at") ?? 0) > 24 * 3_600_000 || (idle && left);
    this.nativeOpen = false;
    over();
    return { report, jsDue };
  },
  passes: 0,

  /** WorkManager runs the work. Resolves when the run is over. */
  async run(source: "periodic" | "media" | "boot"): Promise<"off" | "window" | "native"> {
    if (!this.saved) return "off";
    this.enqueued = false;
    if (source === "media") this.mediaArmed = false;
    const pass = await this.nativePass();
    if (pass && !pass.jsDue) {
      this.enqueued = true;
      this.mediaArmed = true;
      return "native";
    }
    this.loadHost();
    const now = Date.now();
    const event = { openedAt: now, deadlineMs: now + 8.5 * 60_000, charging: true, source, ...(pass ? { nativePass: pass.report } : {}) };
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

/** What a binary with the native pass has on top. */
const nativePassFunctions = {
  setWorkerConfig: async (json: string) => {
    const next = JSON.parse(json);
    mockAndroid.config = { ...next, session: next.session ?? mockAndroid.config?.session ?? null };
  },
  clearWorkerConfig: async () => { mockAndroid.config = null; },
  workerConfigPresent: () => mockAndroid.config !== null,
  workerSessionState: async () => ({ present: !!mockAndroid.config?.session, endedAt: null }),
  ledgerHandoff: async () => {
    mockAndroid.handedOver = true;
    if (!mockAndroid.nativeOpen) return;
    mockAndroid.stopPass = true;
    await mockAndroid.passOver;
  },
};

import statements from "./testing/workerStatements.json";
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

describe("a worker that backs up by itself first", () => {
  type Row = { status: string; attempts: number; remote_file_id: string | null; lease_owner: string | null; waiting_reason: string | null };
  const row = (id: string): Row => mockDb.current!.db.prepare("SELECT status, attempts, remote_file_id, lease_owner, waiting_reason FROM backup_assets WHERE local_id = ?").get(id) as unknown as Row;
  const DAY = 24 * 3_600_000;
  const runs = (kind: string) => mockDb.current!.db.prepare("SELECT * FROM backup_runs WHERE window_kind = ? ORDER BY at, id").all(kind) as unknown as Record<string, unknown>[];

  /** The bundle in a new JS host. */
  const host = (): { ledger: typeof import("./ledger"); link: typeof import("./workerLink") } => {
    jest.resetModules();
    /* eslint-disable @typescript-eslint/no-require-imports */
    Object.defineProperty((require("react-native") as typeof import("react-native")).Platform, "OS", { value: "android", configurable: true });
    const s = require("./settings") as typeof import("./settings");
    s.useBackupSettings.setState({ settings: { ...s.DEFAULT_BACKUP_SETTINGS, autoBackup: true, albumDefaultsApplied: true }, hydrated: true });
    (require("@/files/workspaceStore") as typeof import("@/files/workspaceStore")).useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
    (require("@/analytics/analytics") as typeof import("@/analytics/analytics")).useAnalyticsConsent.setState({ consent: "granted", hydrated: true });
    require("./background");
    return { ledger: require("./ledger"), link: require("./workerLink") };
    /* eslint-enable @typescript-eslint/no-require-imports */
  };
  /** The host is destroyed once nothing holds it. */
  const hostGone = (): void => { mockAndroid.listener = null; mockAndroid.handedOver = false; };
  const run = async (): Promise<string> => { const how = await mockAndroid.run("periodic"); hostGone(); return how; };
  const seed = async (...ids: string[]): Promise<void> => {
    for (const id of ids) mockAndroid.sql("discover", "w1", id, `${id}.jpg`, 1_000, 1_700_000_000, "image/jpeg");
  };

  beforeEach(async () => {
    mockDb.current = memoryDatabase();
    mockSentByJs.length = 0;
    mockRequests.length = 0;
    mockLibrary.left = [];
    Object.assign(mockAndroid, {
      saved: { requiresCharging: false, requiresUnmetered: true, requiresBatteryNotLow: true }, config: null, listener: null, buffered: null, open: false,
      handedOver: false, nativeOpen: false, openTogether: 0, verdicts: {}, msPerFile: 0, loadHost: () => { host(); },
    });
    Object.assign(mockAndroid.native, nativePassFunctions);
  });
  afterEach(() => {
    expect(mockAndroid.openTogether).toBe(0);
    for (const k of Object.keys(nativePassFunctions)) delete (mockAndroid.native as Record<string, unknown>)[k];
    mockAndroid.loadHost = () => {};
  });

  it("the first run is JS's, and leaves the worker what it needs; from then on JS stays away until a day has passed", async () => {
    expect(await run()).toBe("window");
    expect(mockAndroid.config).toMatchObject({ workspaceId: "w1", session: { access: "dosm_w", refresh: "dosr_w" } });
    expect(runs("worker-native")).toEqual([]);

    await seed("a", "b", "c", "d");
    mockAndroid.verdicts = { b: "deduped", c: "wait", d: "charge" };
    mockSteps.length = 0;
    expect(await run()).toBe("native");
    expect(mockSteps).toEqual([]);
    expect(mockSentByJs).toEqual([]);
    expect(row("a")).toMatchObject({ status: "uploaded", remote_file_id: "native_a", lease_owner: null });
    expect(row("c")).toMatchObject({ status: "pending", attempts: 0, waiting_reason: "server_error", lease_owner: null });
    expect(row("d")).toMatchObject({ status: "pending", attempts: 1, lease_owner: null });
    expect(runs("worker-native")).toMatchObject([{ platform: "android", uploaded: 1, deduped: 1, failed: 1, planned: 4, outcome: "ran" }]);

    mockAndroid.verdicts = {};
    mockAndroid.sql("stateSet", "android_js_last_window_at", String(Date.now() - DAY - 1));
    await seed("e");
    expect(await run()).toBe("window");
    // The worker took d and e first; what it put off is still put off.
    expect(mockSentByJs).toEqual([]);
    expect(row("e").remote_file_id).toBe("native_e");
    expect(row("c")).toMatchObject({ status: "pending", waiting_reason: "server_error" });
    expect(Date.now() - Number(mockAndroid.state("android_js_last_window_at"))).toBeLessThan(60_000);
  });

  it("asked for by the worker, JS runs, does what the worker could not, and reports both apart", async () => {
    await run();
    await seed("small", "big");
    mockDb.current!.db.exec("UPDATE backup_assets SET size = 60000000 WHERE local_id = 'big'");
    mockRequests.length = 0;
    expect(await run()).toBe("window");
    expect(mockSentByJs).toEqual(["big"]);
    expect(row("small").remote_file_id).toBe("native_small");
    expect(mockAndroid.state("android_js_requested")).toBeNull();
    const report = mockRequests.find((r) => r.path === "/api/backup/telemetry")!.body;
    expect(report).toMatchObject({ window_kind: "worker", settled: 0, native_pass: { uploaded: 1, deduped: 0, failed: 0, waited: 0, discovered: 0, ms: 5 } });
    expect(runs("worker-native")).toHaveLength(1);
    expect(await run()).toBe("native");
  });

  it("the user opens the app in the middle of a pass: the worker lets go before JS reads, and nothing is sent twice", async () => {
    await run();
    await seed("a", "b", "c", "d", "e", "f");
    mockAndroid.msPerFile = 20;
    const over = mockAndroid.run("periodic");
    await new Promise((r) => setTimeout(r, 50));
    expect(mockAndroid.nativeOpen).toBe(true);
    // The app's own process start: the ledger opens for the screen.
    const { ledger } = host();
    mockAndroid.loadHost = () => {};
    const counts = await ledger.countByStatus("w1");
    expect(mockAndroid.nativeOpen).toBe(false);
    expect(counts.leasedByWorker).toBe(0);
    expect(counts.uploaded).toBeGreaterThan(0);
    expect(counts.pending).toBeGreaterThan(0);
    expect(await over).toBe("window");
    expect(mockSentByJs).toHaveLength(counts.pending);
    for (const id of ["a", "b", "c", "d", "e", "f"]) {
      expect(row(id)).toMatchObject({ status: "uploaded", attempts: 0, lease_owner: null, remote_file_id: mockSentByJs.includes(id) ? `js_${id}` : `native_${id}` });
    }
    // With the app still up, the file is JS's: the next run has no pass.
    expect(await mockAndroid.run("periodic")).toBe("window");
    expect(runs("worker-native")).toHaveLength(1);
    hostGone();
  });

  it("a window that came to nothing leaves the worker's request standing", async () => {
    await run();
    await seed("big");
    mockDb.current!.db.exec("UPDATE backup_assets SET size = 60000000 WHERE local_id = 'big'");
    mockLibrary.fails = true;
    try { expect(await run()).toBe("window"); } finally { mockLibrary.fails = false; }
    expect(mockAndroid.state("android_js_requested")).toBe("1");
    expect(await run()).toBe("window");
    expect(mockSentByJs).toEqual(["big"]);
    expect(mockAndroid.state("android_js_requested")).toBeNull();
  });

  it("does not touch a row the worker still holds", async () => {
    await run();
    await seed("held", "free");
    const { ledger } = host();
    await ledger.openLedger();
    mockAndroid.sql("lease", Date.now() + 60_000, "w1", "held", Date.now());
    expect((await ledger.listOwed("w1", 10, 5)).map((r) => r.local_id)).toEqual(["free"]);
    expect((await ledger.listPlannable("w1", 10, 5)).map((r) => r.local_id)).toEqual(["free"]);
    expect(await ledger.markQueued("w1", "held", { sessionId: "s", jobId: "j", stagedPath: null, fingerprint: null, size: 1 } as never)).toBe(false);
    hostGone();
  });

  it("on a binary without the pass every run is JS's, and nothing of the new kind is written or asked", async () => {
    for (const k of Object.keys(nativePassFunctions)) delete (mockAndroid.native as Record<string, unknown>)[k];
    expect(await run()).toBe("window");
    await seed("a", "b");
    expect(await run()).toBe("window");
    expect([...mockSentByJs].sort()).toEqual(["a", "b"]);
    expect(mockAndroid.answers).toEqual(["ok", "ok"]);
    expect(mockAndroid.config).toBeNull();
    expect(mockDb.current!.db.prepare("SELECT key FROM backup_ext_state").all()).toEqual([]);
    expect(mockRequests.map((r) => r.path)).toEqual(["/api/backup/telemetry", "/api/backup/telemetry"]);
    expect(mockRequests.some((r) => "native_pass" in r.body)).toBe(false);
  });
});
