import { memoryDatabase } from "./testing/memorySqlite";

const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));
const mockKeychain = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockKeychain.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockKeychain.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockKeychain.delete(k); }),
}));
const mockPhone = { available: true, enabled: true };
jest.mock("../../modules/dosya-background-upload", () => ({
  ...jest.requireActual("../../modules/dosya-background-upload"),
  photosUploadExtensionAvailableSafe: () => mockPhone.available,
  photosUploadExtensionStateSafe: async () => ({ enabled: mockPhone.enabled, lastRunAt: null, jobLimit: null, queued: null, completed24h: null }),
}));

import { Platform } from "react-native";
import { completedLast7d, EXTENSION_STALE_MS, pendingByHostLimit, readChainRetirementInput } from "./extensionStats";
import { DEFAULT_HOST_MAX_BYTES } from "./hostApi";
import { EXT_STATE_KEYS, openLedger, setExtState } from "./ledger";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "./settings";
import { useWorkspaceStore } from "@/files/workspaceStore";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const realOS = Platform.OS;
let n = 0;
function add(cols: Record<string, string | number | null>): void {
  const row: Record<string, string | number | null> = { workspace_id: "w1", local_id: `a${++n}`, filename: "a.jpg", size: 0, created_at: 1, ...cols };
  const keys = Object.keys(row);
  mockDb.current!.db.prepare(`INSERT INTO backup_assets (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row));
}

beforeAll(() => { mockDb.current = memoryDatabase(); });
beforeEach(async () => {
  Platform.OS = "ios";
  Object.assign(mockPhone, { available: true, enabled: true });
  mockKeychain.clear();
  await openLedger();
  mockDb.current!.db.exec("DELETE FROM backup_assets; DELETE FROM backup_ext_state");
  useWorkspaceStore.setState({ activeId: "w1" } as never);
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS }, hydrated: true });
  await setExtState(EXT_STATE_KEYS.lastRunAt, String(NOW - 1000));
});
afterAll(() => { Platform.OS = realOS; });

it("counts a week of one workspace, the extension's files apart from the rest", async () => {
  expect(await completedLast7d("w1", NOW)).toEqual({ extension: 0, chain: 0 });
  add({ status: "uploaded", ext_job_id: "J", uploaded_at: NOW - DAY });
  add({ status: "uploaded", ext_job_id: "J", uploaded_at: NOW - 6 * DAY });
  add({ status: "uploaded", ext_job_id: "J", uploaded_at: NOW - 8 * DAY });
  add({ status: "uploaded", uploaded_at: NOW - DAY });
  add({ status: "uploaded", uploaded_at: null });
  add({ status: "pending", ext_job_id: "J" });
  add({ workspace_id: "w2", status: "uploaded", uploaded_at: NOW - DAY });
  expect(await completedLast7d("w1", NOW)).toEqual({ extension: 2, chain: 1 });
});

it("splits the pending rows by who can send them", async () => {
  expect(await pendingByHostLimit("w1", 100)).toEqual({ under: 0, over: 0 });
  add({});
  add({ size: 100 });
  add({ size: 101 });
  add({ host_excluded: 1 });
  add({ staged_path: "/staging/a.jpg" });
  add({ size: 101, attempts: 5 });
  add({ size: 101, status: "uploaded" });
  add({ size: 101, workspace_id: "w2" });
  expect(await pendingByHostLimit("w1", 100)).toEqual({ under: 2, over: 3 });
});

describe("readChainRetirementInput", () => {
  it("puts the figures together, off as shipped", async () => {
    add({ status: "uploaded", ext_job_id: "J", uploaded_at: NOW - DAY });
    add({ size: DEFAULT_HOST_MAX_BYTES });
    add({ size: DEFAULT_HOST_MAX_BYTES + 1 });
    expect(await readChainRetirementInput("w1", NOW)).toEqual({
      retireOnExtension: false, extensionEnabled: true, extensionCompletedLast7d: 1, chainCompletedLast7d: 0,
      pendingUnderHostLimit: 1, pendingOverHostLimit: 1, iosMajorMinor: String(Platform.Version),
    });
    expect(await readChainRetirementInput(undefined, NOW)).toEqual(await readChainRetirementInput("w1", NOW));
  });

  it("goes by the user's own size limit when that is lower", async () => {
    useBackupSettings.setState((s) => ({ settings: { ...s.settings, filters: { ...s.settings.filters, maxBytes: 10 } } }));
    add({ size: 11 });
    expect(await readChainRetirementInput("w1", NOW)).toMatchObject({ pendingUnderHostLimit: 0, pendingOverHostLimit: 1 });
  });

  it("goes by the size limit the server gave, for the workspace it gave it for", async () => {
    const status = { workspaceId: "w1", enabled: true, maxBytes: 50, at: NOW };
    mockKeychain.set("dosya.backup.hostUpload", JSON.stringify({ status }));
    add({ size: 51 });
    expect(await readChainRetirementInput("w1", NOW)).toMatchObject({ pendingUnderHostLimit: 0, pendingOverHostLimit: 1 });
    mockKeychain.set("dosya.backup.hostUpload", JSON.stringify({ status: { ...status, workspaceId: "w2" } }));
    expect(await readChainRetirementInput("w1", NOW)).toMatchObject({ pendingUnderHostLimit: 1, pendingOverHostLimit: 0 });
  });

  it.each<[string, () => unknown]>([
    ["switched off", () => { mockPhone.enabled = false; }],
    ["stopped over its token", () => setExtState(EXT_STATE_KEYS.stoppedReason, "host_token")],
    ["never run", () => setExtState(EXT_STATE_KEYS.lastRunAt, null)],
    ["not run for days", () => setExtState(EXT_STATE_KEYS.lastRunAt, String(NOW - EXTENSION_STALE_MS))],
    ["serving another workspace", () => useBackupSettings.setState((s) => ({ settings: { ...s.settings, destinationIds: ["w2", "w1"] } }))],
  ])("does not count an extension that is %s", async (_name, arrange) => {
    await arrange();
    expect(await readChainRetirementInput("w1", NOW)).toMatchObject({ extensionEnabled: false });
  });

  it("is null where there is no such extension", async () => {
    mockPhone.available = false;
    expect(await readChainRetirementInput("w1", NOW)).toBeNull();
    mockPhone.available = true;
    Platform.OS = "android";
    expect(await readChainRetirementInput("w1", NOW)).toBeNull();
  });
});
