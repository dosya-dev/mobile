const mockKeychain = new Map<string, string>();
const mockLocked = { on: false };
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK: 0, AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => { if (mockLocked.on) throw new Error("locked"); return mockKeychain.get(k) ?? null; }),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockKeychain.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockKeychain.delete(k); }),
}));
/** The phone: the photo library's switch and the file in the app group. */
const mockPhone = { available: true, staysOnWifi: true, enabled: false, file: null as null | Record<string, unknown>, calls: [] as unknown[][], writeFails: false };
const mockNew = {
  photosUploadExtensionAvailable: () => mockPhone.available,
  photosUploadExtensionStaysOnWifi: () => mockPhone.staysOnWifi,
  setPhotosUploadExtensionEnabled: async (...a: unknown[]) => { mockPhone.calls.push(a); mockPhone.enabled = a[0] === true; return mockPhone.enabled; },
  writeHostCredentials: async (c: Record<string, unknown>) => { if (mockPhone.writeFails) throw new Error("disk full"); mockPhone.file = c; },
  clearHostCredentials: async () => { mockPhone.file = null; },
  photosUploadExtensionState: () => ({ enabled: mockPhone.enabled, lastRunAt: null, jobLimit: null, queued: null, completed24h: null }),
};
const mockNative: { current: object | null } = { current: mockNew };
jest.mock("expo-modules-core", () => ({ ...jest.requireActual("expo-modules-core"), requireOptionalNativeModule: (name: string) => (name === "DosyaBackgroundUpload" ? mockNative.current : null) }));
const mockApi = { status: jest.fn(), mint: jest.fn(), revoke: jest.fn() };
jest.mock("./hostApi", () => ({
  ...jest.requireActual("./hostApi"),
  getHostStatus: (...a: unknown[]) => mockApi.status(...a), createHostToken: (...a: unknown[]) => mockApi.mint(...a), revokeHostToken: (...a: unknown[]) => mockApi.revoke(...a),
}));
const mockLedger = { shared: true, progress: { lastRunAt: null, jobLimit: null, queued: null, completed24h: 0, stoppedReason: null } as Record<string, unknown> };
jest.mock("./ledger", () => ({
  isLedgerShared: async () => mockLedger.shared, releaseLeases: jest.fn(async () => 0), setExtState: jest.fn(async () => {}),
  getExtensionProgress: async () => mockLedger.progress, EXT_STATE_KEYS: { stoppedReason: "stopped_reason" },
  distinctWorkspaceIds: async () => [], deletePending: async () => {}, clearScanProgress: async () => {},
}));
const mockAccess = { granted: true, limited: false };
jest.mock("./scanner", () => ({ hasPhotoAccess: async () => mockAccess.granted, isPhotoAccessLimited: async () => mockAccess.limited }));
jest.mock("./folders", () => ({ deviceFolderName: async () => "Pixel of Ada" }));
const mockReport = jest.fn(async (..._a: unknown[]) => {});
jest.mock("./telemetry", () => ({ reportWake: (...a: unknown[]) => mockReport(...a) }));

import { Platform } from "react-native";
import { HostUploadDisabledError } from "./hostApi";
import { releaseLeases, setExtState } from "./ledger";
import {
  forgetHostUpload, readHostUploadState, signOutHostUpload, syncHostUpload, syncHostUploadDaily, watchHostUpload, __resetHostUpload,
} from "./hostUpload";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS, type BackupSettings } from "./settings";
import { useWorkspaceStore } from "@/files/workspaceStore";

const DAY = 24 * 60 * 60 * 1000;
let now = 1_800_000_000_000;
let minted = 0;
const settings = (patch: Partial<BackupSettings>): void => {
  useBackupSettings.setState((s) => ({ settings: { ...s.settings, ...patch } }));
};
const realOS = Platform.OS;

beforeEach(() => {
  Platform.OS = "ios";
  now = 1_800_000_000_000;
  minted = 0;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  __resetHostUpload();
  mockKeychain.clear();
  mockLocked.on = false;
  Object.assign(mockPhone, { available: true, staysOnWifi: true, enabled: false, file: null, calls: [], writeFails: false });
  mockNative.current = mockNew;
  Object.assign(mockLedger, { shared: true, progress: { lastRunAt: null, jobLimit: null, queued: null, completed24h: 0, stoppedReason: null } });
  Object.assign(mockAccess, { granted: true, limited: false });
  mockApi.status.mockReset().mockResolvedValue({ enabled: true, maxBytes: 95, baseUrl: "https://api.dosya.dev" });
  mockApi.mint.mockReset().mockImplementation(async () => ({ token: `t${++minted}`, expiresAt: now + 90 * DAY }));
  mockApi.revoke.mockReset().mockResolvedValue(undefined);
  jest.mocked(releaseLeases).mockClear();
  jest.mocked(setExtState).mockClear();
  mockReport.mockClear();
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, wifiOnly: true, chargingOnly: false }, hydrated: true, locked: false });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
});
afterEach(() => { Platform.OS = realOS; jest.restoreAllMocks(); });

describe("syncHostUpload", () => {
  it("with everything in place: a token, the credentials, and the switch with the Wi-Fi choice", async () => {
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockPhone.file).toEqual({
      token: "t1", tokenExpiresAt: now + 90 * DAY, workspaceId: "w1", baseUrl: "https://api.dosya.dev", maxBytes: 95, wifiOnly: true,
      folderPath: "Mobile Backup/Pixel of Ada/Camera Roll",
    });
    expect(mockPhone.calls).toEqual([[true, { preventsExpensiveNetworkAccess: true }]]);
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: true, checkedAt: now });
    settings({ wifiOnly: false });
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockPhone.calls.at(-1)).toEqual([true, { preventsExpensiveNetworkAccess: false }]);
    expect(mockPhone.file).toMatchObject({ wifiOnly: false, token: "t1" });
    // The answer and the token are kept.
    expect(mockApi.status).toHaveBeenCalledTimes(1);
    expect(mockApi.mint).toHaveBeenCalledTimes(1);
  });

  const gates: [string, () => void][] = [
    ["automatic backup is off", () => settings({ autoBackup: false })],
    ["backup is for the charger only, which iOS does not promise", () => settings({ chargingOnly: true })],
    ["Wi-Fi only is on, and this iOS cannot keep to it", () => { mockPhone.staysOnWifi = false; }],
    ["there is no access to the library", () => { mockAccess.granted = false; }],
    ["the access is to a selection", () => { mockAccess.limited = true; }],
    ["the extension cannot reach the ledger", () => { mockLedger.shared = false; }],
    ["there is no workspace", () => { useWorkspaceStore.setState({ activeId: null } as never); }],
    ["the server says no", () => { now += DAY; mockApi.status.mockResolvedValue({ enabled: false, maxBytes: 95 }); }],
  ];
  it.each(gates)("is never switched on when %s", async (_name, close) => {
    close();
    expect(await syncHostUpload()).toBe("disabled");
    expect(mockPhone).toMatchObject({ enabled: false, file: null, calls: [] });
    expect(mockApi.mint).not.toHaveBeenCalled();
  });
  it.each(gates)("is switched off, cleared and revoked when %s", async (_name, close) => {
    await syncHostUpload();
    close();
    expect(await syncHostUpload()).toBe("disabled");
    expect(mockPhone).toMatchObject({ enabled: false, file: null });
    expect(mockApi.revoke).toHaveBeenCalledWith({ token: "t1" });
    expect(releaseLeases).toHaveBeenCalledWith("ext");
    // Once: there is nothing left to undo.
    await syncHostUpload();
    expect(mockApi.revoke).toHaveBeenCalledTimes(1);
  });

  it("where iOS cannot keep to Wi-Fi it is on for those who allow mobile data, and the server's answer is known either way", async () => {
    mockPhone.staysOnWifi = false;
    expect(await syncHostUpload()).toBe("disabled");
    expect(useBackupSettings.getState().settings.hostUpload.enabled).toBe(true);
    settings({ wifiOnly: false });
    expect(await syncHostUpload()).toBe("enabled");
  });

  it("a phone or a build that cannot do it is left alone", async () => {
    mockPhone.available = false;
    expect(await syncHostUpload()).toBe("unavailable");
    // A newer bundle on an older binary: the module is there, the functions are not.
    mockNative.current = { stage: async () => ({ staged: [], failed: [] }) };
    expect(await syncHostUpload()).toBe("unavailable");
    await syncHostUploadDaily();
    await signOutHostUpload();
    await forgetHostUpload();
    expect(await readHostUploadState()).toBeNull();
    expect(mockApi.status).not.toHaveBeenCalled();
    expect(mockPhone.calls).toEqual([]);
  });

  it("asks the server once a day, keeps an older answer through a failure, and reads a locked phone as no answer", async () => {
    await syncHostUpload();
    now += DAY - 1;
    await syncHostUpload();
    expect(mockApi.status).toHaveBeenCalledTimes(1);
    now += 1;
    mockApi.status.mockRejectedValueOnce(new Error("offline"));
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockApi.status).toHaveBeenCalledTimes(2);
    mockLocked.on = true;
    expect(await syncHostUpload()).toBe("unknown");
    expect(mockPhone.enabled).toBe(true);
  });

  it("limited access: the server is asked, so that the user can be told what full access is for", async () => {
    mockAccess.limited = true;
    expect(await syncHostUpload()).toBe("disabled");
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: true, checkedAt: now });
    expect(mockApi.mint).not.toHaveBeenCalled();
    expect(mockPhone.calls).toEqual([]);
  });

  it("limited access without an answer: off at once, and asked again on the next return", async () => {
    await syncHostUpload();
    mockAccess.limited = true;
    now += DAY;
    // Another workspace, so that no older answer stands.
    useWorkspaceStore.setState({ activeId: "w2" } as never);
    mockApi.status.mockRejectedValueOnce(new Error("offline"));
    expect(await syncHostUpload()).toBe("unknown");
    expect(mockPhone).toMatchObject({ enabled: false, file: null });
    await syncHostUploadDaily();
    expect(useBackupSettings.getState().settings.hostUpload.enabled).toBe(true);
  });

  it("without any answer yet it stays off, and asks again", async () => {
    mockApi.status.mockRejectedValueOnce(new Error("offline"));
    expect(await syncHostUpload()).toBe("unknown");
    expect(mockPhone.calls).toEqual([]);
    expect(await syncHostUpload()).toBe("enabled");
  });

  it("replaces a token with less than seven days left, and revokes both only when it goes off", async () => {
    await syncHostUpload();
    now += 83 * DAY;
    await syncHostUpload();
    expect(mockApi.mint).toHaveBeenCalledTimes(1);
    now += 1;
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockApi.mint).toHaveBeenCalledTimes(2);
    expect(mockPhone.file).toMatchObject({ token: "t2" });
    // Jobs iOS already holds carry the first one.
    expect(mockApi.revoke).not.toHaveBeenCalled();
    settings({ autoBackup: false });
    await syncHostUpload();
    expect(mockApi.revoke.mock.calls.map((c) => c[0].token).sort()).toEqual(["t1", "t2"]);
  });

  it("goes on with the token it has when a new one cannot be had, until that one is out", async () => {
    await syncHostUpload();
    now += 85 * DAY;
    mockApi.mint.mockRejectedValue(new Error("offline"));
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockPhone.file).toMatchObject({ token: "t1" });
    now += 5 * DAY;
    expect(await syncHostUpload()).toBe("unknown");
  });

  it("is off when the server refuses the token for the workspace", async () => {
    mockApi.mint.mockRejectedValueOnce(new HostUploadDisabledError());
    expect(await syncHostUpload()).toBe("disabled");
    expect(mockPhone.calls).toEqual([]);
    expect(useBackupSettings.getState().settings.hostUpload.enabled).toBe(false);
  });

  it("renews what the extension stopped over, and lets it go on", async () => {
    await syncHostUpload();
    mockLedger.progress = { ...mockLedger.progress, stoppedReason: "host_token" };
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockPhone.file).toMatchObject({ token: "t2" });
    expect(setExtState).toHaveBeenCalledWith("stopped_reason", null);
    mockLedger.progress = { ...mockLedger.progress, stoppedReason: "host_disabled" };
    mockApi.status.mockResolvedValueOnce({ enabled: false, maxBytes: 95 });
    expect(await syncHostUpload()).toBe("disabled");
  });

  it("another workspace: the old one's credentials go before the new one is asked about", async () => {
    await syncHostUpload();
    useWorkspaceStore.setState({ activeId: "w2" } as never);
    mockApi.status.mockRejectedValueOnce(new Error("offline"));
    expect(await syncHostUpload()).toBe("unknown");
    expect(mockPhone).toMatchObject({ enabled: false, file: null });
    expect(mockApi.revoke).toHaveBeenCalledWith({ token: "t1" });
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: false, checkedAt: null });
    expect(await syncHostUpload()).toBe("enabled");
    expect(mockPhone.file).toMatchObject({ workspaceId: "w2", token: "t2" });
  });

  it("the user's own size limit holds for iOS too", async () => {
    settings({ filters: { ...DEFAULT_BACKUP_SETTINGS.filters, maxBytes: 40 } });
    await syncHostUpload();
    expect(mockPhone.file).toMatchObject({ maxBytes: 40 });
  });

  it("stays off when the credentials could not be written", async () => {
    mockPhone.writeFails = true;
    expect(await syncHostUpload()).toBe("unknown");
    expect(mockPhone.enabled).toBe(false);
  });

  it("revokes later what could not be revoked at once", async () => {
    await syncHostUpload();
    settings({ autoBackup: false });
    mockApi.revoke.mockRejectedValueOnce(new Error("offline"));
    await syncHostUpload();
    await syncHostUpload();
    expect(mockApi.revoke).toHaveBeenCalledTimes(2);
    await syncHostUpload();
    expect(mockApi.revoke).toHaveBeenCalledTimes(2);
  });
});

describe("sign-out", () => {
  it("switches off, clears and revokes; the purge leaves nothing and asks the server nothing", async () => {
    await syncHostUpload();
    await signOutHostUpload();
    expect(mockPhone).toMatchObject({ enabled: false, file: null });
    expect(mockApi.revoke).toHaveBeenCalledWith({ token: "t1" });
    await forgetHostUpload();
    expect([...mockKeychain.keys()].filter((k) => k.includes("hostUpload"))).toEqual([]);
    expect(mockApi.revoke).toHaveBeenCalledTimes(1);
  });

  it("the purge alone, after a session that was dropped, still takes everything off the phone", async () => {
    await syncHostUpload();
    await forgetHostUpload();
    expect(mockPhone).toMatchObject({ enabled: false, file: null });
    expect(mockApi.revoke).not.toHaveBeenCalled();
  });

  it("a sync that was out on the network puts nothing back", async () => {
    let answer!: (v: unknown) => void;
    mockApi.mint.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const sync = syncHostUpload();
    while (!answer) await new Promise((r) => setImmediate(r));
    await signOutHostUpload();
    await forgetHostUpload();
    answer({ token: "late", expiresAt: now + 90 * DAY });
    expect(await sync).toBe("unknown");
    expect(mockPhone).toMatchObject({ enabled: false, file: null });
    expect(mockApi.revoke).toHaveBeenCalledWith({ token: "late" });
    expect([...mockKeychain.keys()].filter((k) => k.includes("hostUpload"))).toEqual([]);
  });
});

describe("watchHostUpload", () => {
  it("syncs on a setting it depends on and on another workspace, not on the rest", async () => {
    await syncHostUpload();
    const stop = watchHostUpload();
    mockPhone.calls = [];
    settings({ deleteAfterBackup: true });
    await syncIdle();
    expect(mockPhone.calls).toEqual([]);
    settings({ wifiOnly: false });
    await syncIdle();
    expect(mockPhone.calls).toEqual([[true, { preventsExpensiveNetworkAccess: false }]]);
    useWorkspaceStore.setState({ activeId: "w2" } as never);
    await syncIdle();
    expect(mockPhone.file).toMatchObject({ workspaceId: "w2" });
    stop();
    mockPhone.calls = [];
    settings({ autoBackup: false });
    await syncIdle();
    expect(mockPhone.calls).toEqual([]);
  });
  const syncIdle = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };
});

describe("once a day", () => {
  it("syncs, and tells what the extension did since", async () => {
    await syncHostUploadDaily();
    expect(mockPhone.enabled).toBe(true);
    expect(mockReport).not.toHaveBeenCalled();
    await syncHostUploadDaily();
    expect(mockPhone.calls).toHaveLength(1);

    now += DAY;
    mockLedger.progress = { lastRunAt: now - 5_000, jobLimit: 50, queued: 7, completed24h: 31, stoppedReason: null };
    await syncHostUploadDaily();
    expect(mockReport).toHaveBeenCalledWith({ windowKind: "extension", settled: 31, queued: 7, outcome: "ran", at: Math.floor((now - 5_000) / 1000) });
    await syncHostUpload();
    expect(mockReport).toHaveBeenCalledTimes(1);

    now += 2 * DAY;
    await syncHostUploadDaily();
    expect(mockReport).toHaveBeenLastCalledWith({ windowKind: "extension", settled: 31, queued: 7, outcome: "idle", history: false });
  });

  it("does not wait for the next day when the access to the library has changed", async () => {
    mockAccess.limited = true;
    await syncHostUploadDaily();
    expect(mockPhone.enabled).toBe(false);
    mockAccess.limited = false;
    await syncHostUploadDaily();
    expect(mockPhone.enabled).toBe(true);
    mockAccess.granted = false;
    await syncHostUploadDaily();
    expect(mockPhone.enabled).toBe(false);
  });

  it("the dashboard reads the switch and the figures together", async () => {
    await syncHostUpload();
    mockLedger.progress = { lastRunAt: 1, jobLimit: 50, queued: 2, completed24h: 3, stoppedReason: null };
    expect(await readHostUploadState()).toEqual({ enabled: true, lastRunAt: 1, jobLimit: 50, queued: 2, completed24h: 3, stoppedReason: null });
  });
});
