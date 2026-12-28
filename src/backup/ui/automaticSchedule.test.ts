import { Platform } from "react-native";
import { DEFAULT_BACKUP_SETTINGS } from "@/backup/settings";
import { NO_SCHEDULE, readAutomaticSchedule } from "./automaticSchedule";

const mockCharge = jest.fn(async () => true);
const mockWorker = jest.fn(() => true);
jest.mock("../../../modules/dosya-background-upload", () => ({ scheduleChargeWindowSafe: () => mockCharge() }));
jest.mock("../../../modules/dosya-backup-service", () => ({ isBackupWorkerAvailable: () => mockWorker() }));

const settings = { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true };
const os = Platform.OS;
afterEach(() => {
  Platform.OS = os;
  jest.clearAllMocks();
});

describe("readAutomaticSchedule", () => {
  it("reports the charge window only when iOS took the request", async () => {
    Platform.OS = "ios";
    expect((await readAutomaticSchedule(settings, 5)).chargeWindow).toBe(true);
    mockCharge.mockResolvedValueOnce(false);
    expect((await readAutomaticSchedule(settings, 5)).chargeWindow).toBe(false);
    mockCharge.mockRejectedValueOnce(new Error("no"));
    expect(await readAutomaticSchedule(settings, 5)).toEqual(NO_SCHEDULE);
  });

  it("asks for nothing with automatic backup off or nothing left", async () => {
    Platform.OS = "ios";
    expect(await readAutomaticSchedule({ ...settings, autoBackup: false }, 5)).toEqual(NO_SCHEDULE);
    expect(await readAutomaticSchedule(settings, 0)).toEqual(NO_SCHEDULE);
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it("names what the Android worker waits for, and nothing without a worker", async () => {
    Platform.OS = "android";
    const c = { requiresCharging: false, requiresUnmetered: true, requiresBatteryNotLow: true };
    expect((await readAutomaticSchedule(settings, 5)).worker).toEqual({ charging: false, wifi: true });
    expect((await readAutomaticSchedule({ ...settings, androidWorkerConstraints: { ...c, requiresCharging: true } }, 5)).worker).toEqual({ charging: true, wifi: true });
    expect((await readAutomaticSchedule({ ...settings, androidWorkerConstraints: c, chargingOnly: true }, 5)).worker?.charging).toBe(true);
    mockWorker.mockReturnValueOnce(false);
    expect((await readAutomaticSchedule(settings, 5)).worker).toBeNull();
  });
});
