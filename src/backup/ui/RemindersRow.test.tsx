import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "@/backup/settings";
import { setRemindersOn } from "@/backup/reminders";
import { toast } from "@/ui/toast";
import { RemindersRow } from "./RemindersRow";

jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/backup/reminders", () => ({
  SUMMARY_HOUR: 8,
  nextLocalHour: (h: number) => new Date(2026, 11, 28, h),
  setRemindersOn: jest.fn(async () => "on"),
}));

beforeEach(() => {
  jest.clearAllMocks();
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
});

describe("RemindersRow", () => {
  it("is off by default, names both times and turns reminders on", async () => {
    render(<RemindersRow />);
    expect(screen.getByTestId("backup-reminders").props.value).toBe(false);
    expect(screen.getByText(/9:00.PM.*8:00.AM/)).toBeTruthy();
    fireEvent(screen.getByTestId("backup-reminders"), "valueChange", true);
    await waitFor(() => expect(setRemindersOn).toHaveBeenCalledWith(true));
    expect(toast).not.toHaveBeenCalled();
  });

  it("says why when the phone blocks notifications", async () => {
    (setRemindersOn as jest.Mock).mockResolvedValueOnce("denied");
    render(<RemindersRow />);
    fireEvent(screen.getByTestId("backup-reminders"), "valueChange", true);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining("Notifications are off for dosya"), "error"));
  });
});
