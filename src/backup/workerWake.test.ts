/**
 * One Android worker wake from the handler to the line on the dashboard: the
 * upload store, the wake report, the run history (over SQLite) and the line
 * are the real ones. The run itself is a stand-in that puts files in the
 * store the way the pump leaves them.
 */
const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskRegisteredAsync: jest.fn(async () => false) }));
jest.mock("expo-background-task", () => ({ registerTaskAsync: jest.fn(), unregisterTaskAsync: jest.fn(), BackgroundTaskResult: { Success: 1, Failed: 2 } }));
jest.mock("expo-media-library", () => ({ addListener: jest.fn(() => ({ remove: jest.fn() })), MediaType: { photo: "photo", video: "video" } }));
jest.mock("expo-battery", () => ({ BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 }, getBatteryStateAsync: jest.fn(async () => 1) }));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
jest.mock("@/auth/authStore", () => ({
  getAccessToken: () => "dosm_tok",
  useAuthStore: { getState: () => ({ hydrateForBackground: async () => "ready" }) },
}));
jest.mock("@/upload/controller", () => ({ drainPump: jest.fn(async () => {}), setBackupPumpDeadline: jest.fn() }));
jest.mock("./completion", () => ({ whenCompletionsRecorded: async () => {} }));
jest.mock("./policy", () => ({
  ...jest.requireActual("./policy"),
  readPolicyInputs: jest.fn(async () => ({ connected: true, onWifi: true, charging: false, batteryPercent: 90 })),
}));
jest.mock("../../modules/dosya-background-upload", () => ({ backgroundUploadNative: () => null, STAGING_MAX_FILES: 200 }));
const mockRun = jest.fn();
jest.mock("./orchestrator", () => ({
  whenRunIdle: async () => {}, isManuallyStopped: () => false, clearManualStop: () => {}, dropUnstartedBackupItems: () => 0,
  runBackup: () => mockRun(),
}));

import { Platform } from "react-native";
import * as TaskManager from "expo-task-manager";
import { memoryDatabase } from "./testing/memorySqlite";
import "./background";
import { getBackupHistory } from "./history";
import { backgroundRunLine, lastBackgroundRun } from "./ui/backgroundRun";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "./settings";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadStore } from "@/upload/store";

const handler = (TaskManager.defineTask as jest.Mock).mock.calls[0][1] as () => Promise<unknown>;

it("counts the files the worker finished, and the dashboard says so", async () => {
  mockDb.current = memoryDatabase();
  const os = Platform.OS;
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, wifiOnly: false, chargingOnly: false } as never, hydrated: true });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true });
  const item = (id: string, status: string, extra: object = {}) => ({ id, name: id, uri: "file://x", size: 1, mime: "image/jpeg", folderId: null, workspaceId: "w1", progress: 1, status, ...extra });
  mockRun.mockImplementationOnce(async () => {
    useUploadStore.setState({ items: [item("bk_a_1", "uploading"), item("bk_b_2", "uploading"), item("bk_c_3", "uploading"), item("user", "uploading")] as never });
    useUploadStore.setState({ items: [item("bk_a_1", "done", { fileId: "f1" }), item("bk_b_2", "done", { fileId: "f2" }), item("bk_c_3", "done", { fileId: "f3" }), item("user", "done", { fileId: "f4" })] as never });
    // Stored short: it goes from done to error. The others are folded away.
    useUploadStore.setState({ items: [item("bk_c_3", "error")] as never });
    return { scanned: 3, enqueued: 3, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0, planned: 3, stagingMs: 40 };
  });
  try {
    await handler();
  } finally {
    Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  }
  const history = await getBackupHistory();
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({ platform: "android", window_kind: "worker", settled: 2, planned: 3, queued: 3, staging_ms: 40, outcome: "ran" });
  expect(backgroundRunLine(lastBackgroundRun(history))).toMatch(/, 2 files\.$/);
});
