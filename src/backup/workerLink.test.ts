/**
 * The worker's own config and session: the settings, the ledger (over SQLite),
 * the keychain wrapper's callers and the TypeScript half of the module are the
 * real ones. The native side and the server are stand-ins that keep the rules
 * of WorkerConfig in modules/dosya-backup-service.
 */
const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current), defaultDatabaseDirectory: "/data/user/0/dev.dosya/files/SQLite" }));
const mockKeychain = new Map<string, string>();
const mockLocked = { on: false };
jest.mock("@/lib/keychain", () => ({
  getItem: jest.fn(async (k: string) => { if (mockLocked.on) throw new Error("locked"); return mockKeychain.get(k) ?? null; }),
  setItem: jest.fn(async (k: string, v: string) => { mockKeychain.set(k, v); }),
  deleteItem: jest.fn(async (k: string) => { mockKeychain.delete(k); }),
}));
const mockAuth = { session: "ready" as "ready" | "locked" | "none", user: { id: "u1" } as { id: string } | null };
jest.mock("@/auth/authStore", () => ({ useAuthStore: { getState: () => ({ hydrateForBackground: async () => mockAuth.session, user: mockAuth.user }) } }));
jest.mock("expo-device", () => ({ deviceName: "Pixel 9", modelName: "Pixel 9" }));
jest.mock("@/lib/deviceId", () => ({ ensureDeviceId: async () => "a1b2c3d4e5f6" }));

/** The server: one live session per purpose, ended by its id or its refresh token. */
const mockServer = { minted: 0, live: new Set<string>(), offline: false, refuse: null as null | number, onMint: null as null | (() => void | Promise<void>), calls: [] as string[] };
jest.mock("@/api", () => {
  const { ApiError } = jest.requireActual("@/api/errors");
  return {
    ApiError, API_BASE_URL: "https://api.dosya.dev/",
    apiRequest: jest.fn(async (path: string, o: { body: { purpose?: string; refresh_token?: string }; omitAuth?: boolean }) => {
      mockServer.calls.push(path.split("/").pop()!);
      if (mockServer.offline) throw new TypeError("Network request failed");
      if (path.startsWith("/api/me/sessions/mtk_")) {
        if (!mockServer.live.delete(`dosr_${path.split("_").pop()}`)) throw new ApiError("Session not found", 404);
        return { ok: true };
      }
      if (path === "/api/auth/mobile/linked-session") {
        if (mockServer.refuse) throw new ApiError("no", mockServer.refuse);
        expect(o.body).toEqual({ purpose: "backup" });
        mockServer.minted += 1;
        mockServer.live = new Set([`dosr_${mockServer.minted}`]);
        await mockServer.onMint?.();
        return { ok: true, access_token: `dosm_${mockServer.minted}`, refresh_token: `dosr_${mockServer.minted}`, session_id: `mtk_${mockServer.minted}` };
      }
      if (path === "/api/auth/mobile/logout") {
        // With the app's own token on it, this would sign the app out.
        expect(o.omitAuth).toBe(true);
        mockServer.live.delete(o.body.refresh_token!);
        return { ok: true };
      }
      throw new Error(`unexpected ${path}`);
    }),
  };
});

/** The store of the native side. */
const mockNative = {
  config: null as null | Record<string, unknown> & { userId: string; session: null | { access: string; refresh: string } },
  endedAt: null as number | null, writes: 0, readable: true,
};
const mockModule: Record<string, unknown> = {};
const mockFunctions = {
  scheduleWorker: async () => true,
  setWorkerConfig: async (json: string) => {
    const next = JSON.parse(json);
    const same = mockNative.config?.userId === next.userId;
    if (next.session) mockNative.endedAt = null;
    else next.session = same ? mockNative.config!.session : null;
    mockNative.config = next;
    mockNative.writes += 1;
  },
  clearWorkerConfig: async () => { mockNative.config = null; mockNative.endedAt = null; },
  workerConfigPresent: () => mockNative.config !== null,
  workerSessionState: async () => {
    if (!mockNative.readable) throw new Error("keystore");
    return { present: !!mockNative.config?.session, endedAt: mockNative.endedAt };
  },
  ledgerHandoff: async () => {},
};
jest.mock("expo-modules-core", () => {
  const actual = jest.requireActual("expo-modules-core");
  const optional = (name: string): unknown => (name === "DosyaBackupService" ? mockModule : null);
  return new Proxy(actual, { get: (t, key) => (key === "requireOptionalNativeModule" ? optional : t[key]) });
});

import { Platform } from "react-native";
import { memoryDatabase } from "./testing/memorySqlite";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { queryClient } from "@/lib/queryClient";
import { useUploadBlock } from "@/upload/uploadBlock";
import { getExtState, getLastJsWindowAt, isJsWindowRequested, markPairChecked, nativeUnavailableKey, seedAssets, setExtState, setScanProgress, setStatus, clearScanProgress, JS_WINDOW_MAX_AGE_MS, WORKER_STATE_KEYS } from "./ledger";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings, type BackupSettings } from "./settings";
import { forgetWorkerLink, syncWorkerLink, watchWorkerLink, workerWindowEnded, __resetWorkerLink } from "./workerLink";
import { advanceWatermark, clearWatermarks } from "./watermark";

const os = Platform.OS;
const settings = (over: Partial<BackupSettings> = {}): void => {
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, albumDefaultsApplied: true, ...over }, hydrated: true });
};
beforeAll(() => {
  mockDb.current = memoryDatabase();
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
});
afterAll(() => { Object.defineProperty(Platform, "OS", { value: os, configurable: true }); });
beforeEach(() => {
  __resetWorkerLink();
  for (const k of Object.keys(mockModule)) delete mockModule[k];
  Object.assign(mockModule, mockFunctions);
  Object.assign(mockNative, { config: null, endedAt: null, writes: 0, readable: true });
  Object.assign(mockServer, { minted: 0, live: new Set(), offline: false, refuse: null, onMint: null, calls: [] });
  Object.assign(mockAuth, { session: "ready", user: { id: "u1" } });
  mockLocked.on = false;
  mockKeychain.clear();
  queryClient.clear();
  useUploadBlock.setState({ reason: null });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
  settings();
});

describe("the config", () => {
  it("is written with the settings, the folder name and a session of its own, minted once", async () => {
    queryClient.setQueryData(["workspaces"], [{ id: "w1", name: "Personal" }]);
    settings({ filters: { ...DEFAULT_BACKUP_SETTINGS.filters, albumMode: "include", albumIds: ["7"], maxBytes: 9 }, minBatteryPercent: 30 });
    expect(await syncWorkerLink()).toBe("linked");
    expect(mockNative.config).toEqual({
      v: 1, apiBaseUrl: "https://api.dosya.dev", workspaceId: "w1", workspaceName: "Personal", deviceFolderName: "Pixel 9 a1b2c3",
      ledgerPath: "/data/user/0/dev.dosya/files/SQLite/backup.db",
      filters: { mediaTypes: DEFAULT_BACKUP_SETTINGS.filters.mediaTypes, albumIds: ["7"], dateFloor: null, maxBytes: 9 },
      session: { access: "dosm_1", refresh: "dosr_1" }, userId: "u1", deviceId: "a1b2c3d4e5f6",
      requiresUnmetered: true, requiresCharging: false, minBatteryPercent: 30,
    });
    // The worker renewed it since. A change of a setting must not bring the old pair back.
    mockNative.config!.session = { access: "dosm_new", refresh: "dosr_new" };
    settings({ wifiOnly: false });
    expect(await syncWorkerLink()).toBe("linked");
    expect(mockNative.config).toMatchObject({ requiresUnmetered: false, session: { access: "dosm_new", refresh: "dosr_new" } });
    expect(mockServer.minted).toBe(1);
  });

  it("finds the tables the worker reads already made", async () => {
    await syncWorkerLink();
    const tables = await mockDb.current!.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["backup_assets", "backup_ext_state", "backup_folder_cache", "backup_runs"]));
  });

  it("gets another session once the server ended the one before", async () => {
    await syncWorkerLink();
    mockNative.config!.session = null;
    mockNative.endedAt = Date.now();
    expect(await syncWorkerLink()).toBe("linked");
    expect(mockNative.config!.session).toEqual({ access: "dosm_2", refresh: "dosr_2" });
  });

  it("asks for no session where nobody can say whether there is one", async () => {
    mockNative.readable = false;
    expect(await syncWorkerLink()).toBe("unknown");
    expect(mockServer.minted).toBe(0);
    expect(mockNative.config).not.toBeNull();
  });

  it("never carries one account's session into another's config", async () => {
    await syncWorkerLink();
    mockAuth.user = { id: "u2" };
    await syncWorkerLink();
    expect(mockNative.config).toMatchObject({ userId: "u2", session: { refresh: "dosr_2" } });
  });

  it("stays without a session on a server that does not know the purpose, and does not keep asking", async () => {
    mockServer.refuse = 400;
    expect(await syncWorkerLink()).toBe("unknown");
    expect(mockNative.config).toMatchObject({ workspaceId: "w1", session: null });
    await syncWorkerLink();
    expect(mockServer.calls).toEqual(["linked-session"]);
  });

  it.each<[string, () => void]>([
    ["the backup goes to two workspaces", () => settings({ destinationIds: ["w1", "w2"] })],
    ["a full account paused it", () => useUploadBlock.setState({ reason: "Storage limit reached" })],
    ["the camera albums are not worked out yet", () => settings({ albumDefaultsApplied: false })],
    ["nobody is signed in", () => { mockAuth.session = "none"; }],
  ])("is taken away when %s", async (_name, arrange) => {
    await syncWorkerLink();
    arrange();
    expect(await syncWorkerLink()).toBe("cleared");
    expect(mockNative.config).toBeNull();
  });

  it.each<[string, () => void]>([
    ["session", () => { mockAuth.session = "locked"; }],
    ["account", () => { mockAuth.user = null; }],
    ["settings", () => { mockLocked.on = true; useBackupSettings.setState({ hydrated: false }); }],
  ])("stays as it is when the %s cannot be read", async (_name, arrange) => {
    await syncWorkerLink();
    const before = JSON.stringify(mockNative.config);
    arrange();
    expect(await syncWorkerLink()).toBe("unknown");
    expect(JSON.stringify(mockNative.config)).toBe(before);
  });
});

describe("backup off", () => {
  it("ends the session on the server too, whatever the worker made of it", async () => {
    await syncWorkerLink();
    settings({ autoBackup: false });
    expect(await syncWorkerLink()).toBe("cleared");
    expect(mockNative.config).toBeNull();
    expect(mockServer.live.size).toBe(0);
    // Once.
    mockServer.calls = [];
    await syncWorkerLink();
    expect(mockServer.calls).toEqual([]);
  });

  it("tries again when the server was not there", async () => {
    await syncWorkerLink();
    settings({ autoBackup: false });
    mockServer.offline = true;
    expect(await syncWorkerLink()).toBe("cleared");
    expect(mockNative.config).toBeNull();
    mockServer.offline = false;
    await syncWorkerLink();
    expect(mockServer.live.size).toBe(0);
  });

  it("a session that is over already is not asked about again", async () => {
    await syncWorkerLink();
    mockServer.live.clear();
    settings({ autoBackup: false });
    await syncWorkerLink();
    mockServer.calls = [];
    await syncWorkerLink();
    expect(mockServer.calls).toEqual([]);
  });

  it("asks nothing of the server when there never was a session", async () => {
    settings({ autoBackup: false });
    expect(await syncWorkerLink()).toBe("cleared");
    expect(mockServer.calls).toEqual([]);
  });
});

describe("a sign-out", () => {
  it("takes the config away, and a sync that is out on the network puts nothing back", async () => {
    let answer: () => void = () => {};
    mockServer.onMint = () => new Promise((r) => { answer = r; });
    const sync = syncWorkerLink();
    while (mockServer.minted === 0) await new Promise((r) => setTimeout(r, 1));
    await forgetWorkerLink();
    expect(mockNative.config).toBeNull();
    answer();
    expect(await sync).toBe("unknown");
    expect(mockNative.config).toBeNull();
    expect(mockServer.live.size).toBe(0);
  });
});

describe("what the config depends on", () => {
  const settle = async (): Promise<void> => { await new Promise((r) => setTimeout(r, 0)); await syncWorkerLink(); };
  it("brings it up to date when it changes, and only then", async () => {
    await syncWorkerLink();
    const stop = watchWorkerLink();
    let writes = mockNative.writes;
    const wrote = async (): Promise<number> => { await settle(); const n = mockNative.writes - writes - 1; writes = mockNative.writes; return n; };
    await useBackupSettings.getState().update({ reminderHour: 9 });
    expect(await wrote()).toBe(0);
    await useBackupSettings.getState().update({ chargingOnly: true });
    expect(await wrote()).toBe(1);
    expect(mockNative.config).toMatchObject({ requiresCharging: true });
    useWorkspaceStore.setState({ activeId: "w2" } as never);
    expect(await wrote()).toBe(1);
    expect(mockNative.config).toMatchObject({ workspaceId: "w2" });
    useUploadBlock.setState({ reason: "Storage limit reached" });
    await settle();
    expect(mockNative.config).toBeNull();
    useUploadBlock.setState({ reason: null });
    await settle();
    expect(mockNative.config).not.toBeNull();
    stop();
    writes = mockNative.writes;
    await useBackupSettings.getState().update({ chargingOnly: false });
    expect(await wrote()).toBe(0);
  });
});

it("with originals deleted after backup every run is JS's, from the moment it is switched on until it is off", async () => {
  await syncWorkerLink();
  const stop = watchWorkerLink();
  await useBackupSettings.getState().update({ deleteAfterBackup: true });
  await syncWorkerLink();
  expect(mockNative.config).toBeNull();
  expect(mockServer.live.size).toBe(0);
  await useBackupSettings.getState().update({ deleteAfterBackup: false });
  await syncWorkerLink();
  expect(mockNative.config).toMatchObject({ workspaceId: "w1", session: { access: "dosm_2" } });
  stop();
});

it("a refusal that is dealt with no longer keeps the worker away from the workspace", async () => {
  const later = String(Date.now() + 3_600_000);
  await setExtState(nativeUnavailableKey("w1"), later);
  const stop = watchWorkerLink();
  useUploadBlock.setState({ reason: "Storage limit reached" });
  await syncWorkerLink();
  expect(await getExtState(nativeUnavailableKey("w1"))).toBe(later);
  useUploadBlock.setState({ reason: null });
  await syncWorkerLink();
  expect(await getExtState(nativeUnavailableKey("w1"))).toBeNull();
  stop();
});

describe("a worker window", () => {
  it("answers the worker's request, and lets it go on alone for a day", async () => {
    await setExtState(WORKER_STATE_KEYS.jsRequested, "1");
    const before = Date.now();
    await workerWindowEnded();
    expect(await getLastJsWindowAt()).toBeGreaterThanOrEqual(before);
    expect(await isJsWindowRequested()).toBe(false);
  });

  it("asks for the next one too while the full look through the library is not over", async () => {
    await setScanProgress("w1", { cursor: "{}", scanned: 10 } as never);
    await workerWindowEnded();
    expect(await isJsWindowRequested()).toBe(true);
    await clearScanProgress();
    await workerWindowEnded();
    expect(await isJsWindowRequested()).toBe(false);
  });

  it("asks for the next one too while there are Motion Photos whose video is not out yet", async () => {
    await seedAssets("w1", [{ local_id: "motion", filename: "PXL.MP.jpg", created_at: 1 }]);
    await setStatus("w1", "motion", "uploaded", { remoteFileId: "f1" });
    await workerWindowEnded();
    expect(await isJsWindowRequested()).toBe(true);
    await markPairChecked("w1", "motion");
    await workerWindowEnded();
    expect(await isJsWindowRequested()).toBe(false);
  });

  it("the worker's day alone runs from the last full look, not from a window that had no need of one", async () => {
    const hours = (n: number): number => Math.floor(Date.now() / 1000) - n * 3_600;
    try {
      await advanceWatermark("w1", 1, { fullScan: true, now: hours(20) });
      await workerWindowEnded();
      expect(await getLastJsWindowAt()).toBe(hours(20) * 1000);
      // Overdue although the window ran: the library cannot be read. Not a
      // reason for JS in every run.
      await advanceWatermark("w1", 1, { fullScan: true, now: hours(30) });
      await workerWindowEnded();
      expect(Date.now() - (await getLastJsWindowAt())!).toBeLessThan(JS_WINDOW_MAX_AGE_MS / 2);
    } finally {
      await clearWatermarks();
    }
  });
});

it("a binary without the config functions: nothing is written, asked or minted", async () => {
  await setExtState(WORKER_STATE_KEYS.jsRequested, null);
  await setExtState(WORKER_STATE_KEYS.lastJsWindowAt, null);
  for (const missing of ["setWorkerConfig", "clearWorkerConfig", "workerSessionState", "ledgerHandoff"]) {
    Object.assign(mockModule, mockFunctions);
    delete mockModule[missing];
    expect(await syncWorkerLink()).toBe("unavailable");
    await workerWindowEnded();
  }
  expect(await getLastJsWindowAt()).toBeNull();
  expect([mockNative.writes, mockServer.calls]).toEqual([0, []]);
  await expect(forgetWorkerLink()).resolves.toBeUndefined();
});
