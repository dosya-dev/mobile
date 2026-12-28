import * as Notifications from "expo-notifications";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadBlock } from "@/upload/uploadBlock";
import { getBackupHistory, type BackupRunRecord } from "./history";
import { countByStatus } from "./ledger";
import { useBackupRun } from "./runState";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "./settings";
import { lastBackgroundRun } from "./ui/backgroundRun";
import {
  __resetBackupReminders, EVENING_REMINDER_ID, filesLastNight, NIGHT_SUMMARY_ID, nextLocalHour,
  setRemindersOn, startBackupReminders, syncBackupReminders,
} from "./reminders";

jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async (r: { identifier: string }) => r.identifier),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  setNotificationChannelAsync: jest.fn(async () => null),
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DATE: "date" },
}));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
jest.mock("./ledger", () => ({ countByStatus: jest.fn() }));
jest.mock("./watermark", () => ({ clearWatermarks: jest.fn() }));
jest.mock("./history", () => ({ getBackupHistory: jest.fn() }));
jest.mock("./foregroundService", () => ({ stopBackupService: jest.fn() }));

const N = Notifications as jest.Mocked<typeof Notifications>;
const counts = countByStatus as jest.Mock;
const history = getBackupHistory as jest.Mock;

const at = (day: number, hour: number, min = 0) => new Date(2026, 11, day, hour, min).getTime();
const run = (ms: number, o: Partial<BackupRunRecord>): BackupRunRecord => ({
  id: "r", workspace_name: null, uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: Math.floor(ms / 1000), ...o,
});
const scheduled = (id: string) =>
  N.scheduleNotificationAsync.mock.calls.map((c) => c[0]).filter((r) => r.identifier === id).at(-1);
const put = (o: Partial<typeof DEFAULT_BACKUP_SETTINGS>) =>
  useBackupSettings.setState({ hydrated: true, locked: false, settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true, reminderHour: 21, ...o } });

beforeEach(() => {
  __resetBackupReminders();
  jest.clearAllMocks();
  put({});
  useWorkspaceStore.setState({ activeId: "w1" } as never);
  useUploadBlock.setState({ reason: null });
  N.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
  counts.mockResolvedValue({ pending: 3, queued: 0 });
  history.mockResolvedValue([]);
});

describe("nextLocalHour", () => {
  it("is today while the hour is ahead, and tomorrow from the hour on", () => {
    expect(nextLocalHour(21, at(28, 20, 59)).getTime()).toBe(at(28, 21));
    expect(nextLocalHour(21, at(28, 21)).getTime()).toBe(at(29, 21));
  });
});

describe("filesLastNight", () => {
  it("adds up the background runs of the night and nothing else", () => {
    const h = [
      run(at(29, 6), { window_kind: "charge", settled: 100 }),
      run(at(29, 2), { window_kind: "relaunch", settled: 40, uploaded: 99 }),
      run(at(29, 1), { window_kind: "worker", uploaded: 60 }),
      run(at(28, 23), { window_kind: "processing", settled: 40 }),
      run(at(28, 22), { window_kind: "foreground", uploaded: 7 }),
      run(at(28, 22), { uploaded: 7 }),
      run(at(28, 9), { window_kind: "worker", settled: 500 }),
    ];
    expect(filesLastNight(h, new Date(at(29, 8)))).toBe(240);
  });

  it("counts a night on the overnight screen, which the background line does not claim", () => {
    const h = [run(at(29, 7), { window_kind: "overnight", settled: 900 })];
    expect(filesLastNight(h, new Date(at(29, 8)))).toBe(900);
    expect(lastBackgroundRun(h, at(29, 8))).toBeNull();
  });
});

describe("syncBackupReminders", () => {
  it("schedules one evening reminder at the chosen hour while files are left", async () => {
    await syncBackupReminders(at(28, 12));
    const r = scheduled(EVENING_REMINDER_ID)!;
    expect((r.trigger as { date: Date }).date.getTime()).toBe(at(28, 21));
    expect(r.trigger).not.toHaveProperty("repeats");
    expect(r.content.title).toBe("Plug in tonight");
    expect(r.content.data).toEqual({ url: "/(tabs)/backup" });
    expect(scheduled(NIGHT_SUMMARY_ID)).toBeUndefined();
  });

  it("points at the overnight screen when nothing backs up by itself", async () => {
    put({ autoBackup: false });
    await syncBackupReminders(at(28, 12));
    const r = scheduled(EVENING_REMINDER_ID)!;
    expect(r.content.body).toContain("tap Back up tonight");
    expect(r.content.data).toEqual({ url: "/backup-overnight" });
  });

  it("counts every destination, queued files included", async () => {
    put({ destinationIds: ["a", "b"] });
    counts.mockImplementation(async (id: string) => ({ pending: 0, queued: id === "b" ? 1 : 0 }));
    await syncBackupReminders(at(28, 12));
    expect(scheduled(EVENING_REMINDER_ID)).toBeDefined();
  });

  it("takes the reminder away once nothing is left, or while backup is paused", async () => {
    counts.mockResolvedValue({ pending: 0, queued: 0 });
    await syncBackupReminders(at(28, 12));
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(N.cancelScheduledNotificationAsync).toHaveBeenCalledWith(EVENING_REMINDER_ID);

    counts.mockResolvedValue({ pending: 3, queued: 0 });
    useUploadBlock.setState({ reason: "Storage full" });
    await syncBackupReminders(at(28, 12));
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it("schedules the summary for the morning with the night's count", async () => {
    history.mockResolvedValue([run(at(29, 2), { window_kind: "relaunch", settled: 240 })]);
    await syncBackupReminders(at(29, 3));
    const r = scheduled(NIGHT_SUMMARY_ID)!;
    expect(r.content.title).toBe("Last night: 240 files backed up");
    expect((r.trigger as { date: Date }).date.getTime()).toBe(at(29, 8));
  });

  it.each([
    ["reminders are off", () => put({ reminderHour: null })],
    ["the phone blocks notifications", () => N.getPermissionsAsync.mockResolvedValue({ granted: false } as never)],
  ])("cancels both when %s", async (_n, arrange) => {
    arrange();
    history.mockResolvedValue([run(at(29, 2), { window_kind: "relaunch", settled: 240 })]);
    await syncBackupReminders(at(29, 3));
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(N.cancelScheduledNotificationAsync).toHaveBeenCalledWith(EVENING_REMINDER_ID);
    expect(N.cancelScheduledNotificationAsync).toHaveBeenCalledWith(NIGHT_SUMMARY_ID);
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it("changes nothing while the settings cannot be read, and never throws", async () => {
    const hydrate = jest.spyOn(useBackupSettings.getState(), "hydrate").mockResolvedValue("locked");
    await syncBackupReminders(at(28, 12));
    expect(N.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
    hydrate.mockRestore();
    counts.mockRejectedValue(new Error("busy"));
    await expect(syncBackupReminders(at(28, 12))).resolves.toBeUndefined();
  });
});

describe("setRemindersOn", () => {
  it("asks for the permission, stores 21 and schedules", async () => {
    put({ reminderHour: null });
    N.getPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true } as never);
    N.requestPermissionsAsync.mockResolvedValue({ granted: true } as never);
    expect(await setRemindersOn(true)).toBe("on");
    expect(useBackupSettings.getState().settings.reminderHour).toBe(21);
    expect(scheduled(EVENING_REMINDER_ID)).toBeDefined();
  });

  it("stays off when the phone refuses", async () => {
    put({ reminderHour: null });
    N.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false } as never);
    expect(await setRemindersOn(true)).toBe("denied");
    expect(useBackupSettings.getState().settings.reminderHour).toBeNull();
  });

  it("off cancels both", async () => {
    expect(await setRemindersOn(false)).toBe("off");
    expect(useBackupSettings.getState().settings.reminderHour).toBeNull();
    expect(N.cancelScheduledNotificationAsync).toHaveBeenCalledWith(EVENING_REMINDER_ID);
  });
});

describe("startBackupReminders", () => {
  it("cancels when the account's settings are reset, and re-reads when a run ends", async () => {
    startBackupReminders();
    startBackupReminders();
    await syncBackupReminders();
    N.scheduleNotificationAsync.mockClear();
    useBackupRun.setState({ phase: "uploading" });
    useBackupRun.setState({ phase: "idle" });
    await syncBackupReminders();
    expect(N.scheduleNotificationAsync).toHaveBeenCalledTimes(2); // the run's, and this one

    N.scheduleNotificationAsync.mockClear();
    N.cancelScheduledNotificationAsync.mockClear();
    put({ reminderHour: null });
    await new Promise((r) => setImmediate(r));
    await syncBackupReminders();
    expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(N.cancelScheduledNotificationAsync).toHaveBeenCalledWith(EVENING_REMINDER_ID);
  });
});
