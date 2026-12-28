import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as Battery from "expo-battery";
import BackupOvernightScreen from "./backup-overnight";
import { countByStatus } from "@/backup/ledger";
import { hasPhotoAccess } from "@/backup/scanner";
import { useBackupRun } from "@/backup/runState";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "@/backup/settings";
import { startOvernightRun } from "@/backup/ui/overnight";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { usePacing } from "@/upload/pacing";
import { useUploadStore } from "@/upload/store";
import { useUploadBlock } from "@/upload/uploadBlock";

jest.mock("expo-keep-awake", () => ({ activateKeepAwakeAsync: jest.fn(async () => {}), deactivateKeepAwake: jest.fn(async () => {}) }));
let mockBattery: (e: { batteryState: number }) => void = () => {};
const mockRemove = jest.fn();
jest.mock("expo-battery", () => ({
  BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3 },
  getBatteryStateAsync: jest.fn(async () => 2),
  addBatteryStateListener: jest.fn((fn: never) => { mockBattery = fn; return { remove: mockRemove }; }),
}));
const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
const mockPlugged = jest.fn((): boolean | null => null);
jest.mock("../modules/dosya-backup-service", () => ({ isPluggedInSafe: () => mockPlugged() }));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void | (() => void)) => { const React = require("react"); React.useEffect(cb, [cb]); },
}));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/backup/ledger", () => ({ countByStatus: jest.fn() }));
jest.mock("@/backup/scanner", () => ({ countLibraryAssets: jest.fn(async () => 240), hasPhotoAccess: jest.fn(async () => true) }));
jest.mock("@/backup/ui/RemindersRow", () => ({ RemindersRow: () => null }));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1", name: "Personal" }] }) }));
const mockEnd = jest.fn();
let mockFinish: () => void = () => {};
jest.mock("@/backup/ui/overnight", () => ({
  startOvernightRun: jest.fn(() => ({ done: new Promise<void>((r) => { mockFinish = r; }), end: mockEnd })),
}));

const left = (uploaded: number) =>
  (countByStatus as jest.Mock).mockResolvedValue({ pending: 240 - uploaded, queued: 0, uploaded, skipped_large: 0, error: 0, waiting: 0 });

beforeEach(() => {
  jest.clearAllMocks();
  (Battery.getBatteryStateAsync as jest.Mock).mockResolvedValue(2);
  (hasPhotoAccess as jest.Mock).mockResolvedValue(true);
  left(100);
  useWorkspaceStore.setState({ activeId: "w1" } as never);
  useBackupSettings.setState({ hydrated: true, settings: { ...DEFAULT_BACKUP_SETTINGS } });
  useBackupRun.setState({ phase: "idle", backgroundJobs: 0 });
  useUploadStore.setState({ items: [] });
  useUploadBlock.setState({ reason: null });
  usePacing.setState({ thermal: "nominal", charging: true, connected: true, onWifi: true, policyOverride: { wifi: false, charging: false } });
});

describe("BackupOvernightScreen", () => {
  it("on the charger: starts, holds the screen on, shows the count, and remembers the opt-in", async () => {
    render(<BackupOvernightScreen />);
    expect(await screen.findByText("Backing up")).toBeTruthy();
    expect(startOvernightRun).toHaveBeenCalledWith([{ id: "w1", name: "Personal" }]);
    expect(activateKeepAwakeAsync).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("overnight-count")).toHaveTextContent("100 of 240");
    expect(useBackupSettings.getState().settings.overnightBackup).toBe(true);
  });

  it("unplugged: waits with the screen free to sleep, and starts when plugged in", async () => {
    (Battery.getBatteryStateAsync as jest.Mock).mockResolvedValue(1);
    render(<BackupOvernightScreen />);
    expect(await screen.findByText("Plug in to start")).toBeTruthy();
    expect(startOvernightRun).not.toHaveBeenCalled();
    expect(activateKeepAwakeAsync).not.toHaveBeenCalled();
    await act(async () => mockBattery({ batteryState: 2 }));
    await waitFor(() => expect(startOvernightRun).toHaveBeenCalledTimes(1));
    // Reaching full is not plugging in again.
    await act(async () => mockBattery({ batteryState: 3 }));
    expect(startOvernightRun).toHaveBeenCalledTimes(1);
  });

  it("stops and lets the screen sleep when unplugged", async () => {
    render(<BackupOvernightScreen />);
    await screen.findByText("Backing up");
    await act(async () => mockBattery({ batteryState: 1 }));
    expect(mockEnd).toHaveBeenCalledWith("interrupted");
    expect(deactivateKeepAwake).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Plug in to start")).toBeTruthy();
  });

  it("Stop ends the run as the user's choice, even once only its uploads are left", async () => {
    render(<BackupOvernightScreen />);
    await screen.findByText("Backing up");
    act(() => useBackupRun.setState({ phase: "uploading" }));
    await act(async () => mockFinish());
    fireEvent.press(await screen.findByTestId("overnight-stop"));
    expect(mockEnd).toHaveBeenCalledWith("user");
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it("ends the run when the screen goes away", async () => {
    const view = render(<BackupOvernightScreen />);
    await screen.findByText("Backing up");
    view.unmount();
    expect(mockEnd).toHaveBeenCalledWith("interrupted");
    expect(mockRemove).toHaveBeenCalled();
    expect(deactivateKeepAwake).toHaveBeenCalled();
  });

  it("says so when nothing is left, and stops holding the screen", async () => {
    render(<BackupOvernightScreen />);
    await screen.findByText("Backing up");
    left(240);
    await act(async () => mockFinish());
    expect(await screen.findByText("Nothing left to back up")).toBeTruthy();
    expect(deactivateKeepAwake).toHaveBeenCalled();
  });

  it.each([
    [{ error: 3, skipped_large: 2 }, "3 backup items failed", "Failed items"],
    [{ error: 0, skipped_large: 2 }, "2 too large", "Skipped by your size limit"],
  ])("does not claim everything is backed up when files were left out (%j)", async (counts, heading, link) => {
    render(<BackupOvernightScreen />);
    await screen.findByText("Backing up");
    (countByStatus as jest.Mock).mockResolvedValue({ pending: 0, queued: 0, uploaded: 240 - counts.error - counts.skipped_large, waiting: 0, ...counts });
    await act(async () => mockFinish());
    expect(await screen.findByText(heading)).toBeTruthy();
    expect(screen.queryByText("Nothing left to back up")).toBeNull();
    expect(Boolean(screen.queryByTestId("overnight-too-large"))).toBe(counts.error > 0);
    expect(screen.getByTestId("overnight-not-backed-up")).toHaveTextContent(link);
    fireEvent.press(screen.getByTestId("overnight-not-backed-up"));
    expect(mockRouter.push).toHaveBeenCalledWith("/backup-failed");
  });

  it("on Android, a cable that is in counts although the battery is not charging", async () => {
    mockPlugged.mockReturnValue(true);
    try {
      (Battery.getBatteryStateAsync as jest.Mock).mockResolvedValue(1);
      render(<BackupOvernightScreen />);
      expect(await screen.findByText("Backing up")).toBeTruthy();
      await act(async () => mockBattery({ batteryState: 1 }));
      expect(mockEnd).not.toHaveBeenCalled();
      mockPlugged.mockReturnValue(false);
      await act(async () => mockBattery({ batteryState: 1 }));
      expect(mockEnd).toHaveBeenCalledWith("interrupted");
    } finally {
      mockPlugged.mockReturnValue(null);
    }
  });

  it("offers to start again when the run ended with files left", async () => {
    render(<BackupOvernightScreen />);
    await screen.findByText("Backing up");
    await act(async () => mockFinish());
    fireEvent.press(await screen.findByTestId("overnight-start"));
    await waitFor(() => expect(startOvernightRun).toHaveBeenCalledTimes(2));
  });

  it("names the Wi-Fi hold", async () => {
    usePacing.setState({ onWifi: false });
    render(<BackupOvernightScreen />);
    expect(await screen.findByText("Paused - waiting for Wi-Fi")).toBeTruthy();
  });

  it("sends a user without photo access to the Backup tab, which explains it", async () => {
    (hasPhotoAccess as jest.Mock).mockResolvedValue(false);
    render(<BackupOvernightScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/backup"));
    expect(startOvernightRun).not.toHaveBeenCalled();
  });
});
