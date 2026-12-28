import { AppState, Linking } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { DEFAULT_BACKUP_SETTINGS, useBackupSettings } from "@/backup/settings";
import type { ExtensionProgress } from "@/backup/ledger";
import { SystemUploadsCard } from "./SystemUploadsCard";
import { SystemUploadsRow } from "./SystemUploadsRow";
import {
  NO_SYSTEM_UPLOADS,
  readSystemUploads,
  systemUploadsLine,
  systemUploadsNeedFullAccess,
  systemUploadsRunning,
  type SystemUploads,
} from "./systemUploads";

const mockAvailable = jest.fn(() => true);
const mockStaysOnWifi = jest.fn(() => true);
jest.mock("../../../modules/dosya-background-upload", () => ({
  photosUploadExtensionAvailableSafe: () => mockAvailable(),
  photosUploadExtensionStaysOnWifiSafe: () => mockStaysOnWifi(),
}));
const mockState = jest.fn();
jest.mock("@/backup/hostUpload", () => ({ readHostUploadState: () => mockState() }));
const mockLimited = jest.fn(async () => false);
jest.mock("@/backup/scanner", () => ({ isPhotoAccessLimited: () => mockLimited() }));

const progress = (over: Partial<ExtensionProgress> = {}): ExtensionProgress => ({
  lastRunAt: 1, jobLimit: 50, queued: 12, completed24h: 340, stoppedReason: null, ...over,
});
const on: SystemUploads = { available: true, enabled: true, limited: false, staysOnWifi: true, progress: progress() };
const offered = { autoBackup: true, chargingOnly: false, wifiOnly: true, hostUpload: { enabled: true, checkedAt: 1 } };
const settings = (over: Partial<typeof DEFAULT_BACKUP_SETTINGS>) =>
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, ...over } });

beforeEach(() => {
  mockAvailable.mockReturnValue(true);
  mockStaysOnWifi.mockReturnValue(true);
  mockState.mockResolvedValue({ ...progress(), enabled: true });
  mockLimited.mockResolvedValue(false);
  settings(offered);
});

describe("readSystemUploads", () => {
  it("asks nothing further where the extension does not exist", async () => {
    mockAvailable.mockReturnValue(false);
    mockState.mockClear();
    expect(await readSystemUploads()).toEqual(NO_SYSTEM_UPLOADS);
    expect(mockState).not.toHaveBeenCalled();
  });

  it("reads an unknown state as off", async () => {
    mockState.mockResolvedValue(null);
    expect((await readSystemUploads()).enabled).toBe(false);
  });
});

describe("systemUploadsRunning", () => {
  it("needs the phone, the server and automatic backup to agree", () => {
    expect(systemUploadsRunning(on, offered)).toBe(true);
    expect(systemUploadsRunning({ ...on, enabled: false }, offered)).toBe(false);
    expect(systemUploadsRunning({ ...on, limited: true }, offered)).toBe(false);
    expect(systemUploadsRunning(on, { ...offered, autoBackup: false })).toBe(false);
    expect(systemUploadsRunning(on, { ...offered, chargingOnly: true })).toBe(false);
    expect(systemUploadsRunning(on, { ...offered, hostUpload: { enabled: false, checkedAt: 1 } })).toBe(false);
  });

  it("is off with Wi-Fi only where iOS cannot keep to it", () => {
    expect(systemUploadsRunning({ ...on, staysOnWifi: false }, offered)).toBe(false);
    expect(systemUploadsRunning({ ...on, staysOnWifi: false }, { ...offered, wifiOnly: false })).toBe(true);
    // Full access would not turn them on.
    expect(systemUploadsNeedFullAccess({ ...on, limited: true, staysOnWifi: false }, offered)).toBe(false);
  });

  it("is not running once a run stopped on a refusal", () => {
    expect(systemUploadsRunning({ ...on, progress: progress({ stoppedReason: "host_token" }) }, offered)).toBe(false);
  });
});

it("asks for full access only where the server offers these uploads", () => {
  const limited = { ...on, limited: true };
  expect(systemUploadsNeedFullAccess(limited, offered)).toBe(true);
  expect(systemUploadsNeedFullAccess(on, offered)).toBe(false);
  expect(systemUploadsNeedFullAccess(limited, { ...offered, autoBackup: false })).toBe(false);
  expect(systemUploadsNeedFullAccess(limited, { ...offered, chargingOnly: true })).toBe(false);
  expect(systemUploadsNeedFullAccess(limited, { ...offered, hostUpload: { enabled: false, checkedAt: 1 } })).toBe(false);
});

describe("systemUploadsLine", () => {
  it("counts what was sent and what iOS still has", () => {
    expect(systemUploadsLine(progress())).toBe("Uploaded in the last 24 hours: 340 · Handed to iOS: 12");
  });
  it("leaves out an empty queue", () => {
    expect(systemUploadsLine(progress({ queued: 0 }))).toBe("Uploaded in the last 24 hours: 340");
  });
  it("says so before the first run, and nothing when the ledger could not be read", () => {
    expect(systemUploadsLine(progress({ lastRunAt: null, queued: null, completed24h: 0 }))).toBe("No uploads by iOS yet");
    expect(systemUploadsLine(null)).toBeNull();
  });
});

describe("SystemUploadsCard", () => {
  it("says who decides when, without a promise", () => {
    render(<SystemUploadsCard progress={progress()} />);
    expect(screen.getByText("iOS uploads in the background")).toBeTruthy();
    expect(screen.getByText("iOS schedules these uploads itself; most happen while charging on Wi-Fi.")).toBeTruthy();
    expect(screen.getByTestId("system-uploads-count")).toHaveTextContent(/340/);
  });
  it("drops the count line when there is nothing to count from", () => {
    render(<SystemUploadsCard progress={null} />);
    expect(screen.queryByTestId("system-uploads-count")).toBeNull();
  });
});

describe("SystemUploadsRow", () => {
  it("reports on, and cannot be switched", async () => {
    render(<SystemUploadsRow />);
    const sw = await screen.findByTestId("backup-system-uploads-switch");
    await waitFor(() => expect(sw.props.value).toBe(true));
    expect(sw.props.disabled).toBe(true);
  });

  it("names the workspace when the server said no", async () => {
    settings({ autoBackup: true, hostUpload: { enabled: false, checkedAt: 5 } });
    render(<SystemUploadsRow />);
    expect(await screen.findByText("Not available for this workspace yet")).toBeTruthy();
    expect(screen.getByTestId("backup-system-uploads-switch").props.value).toBe(false);
  });

  it("says why it is off beside Only while charging", async () => {
    settings({ ...offered, chargingOnly: true });
    render(<SystemUploadsRow />);
    expect(await screen.findByText("Off while “Only while charging” is on")).toBeTruthy();
    expect(screen.getByTestId("backup-system-uploads-switch").props.value).toBe(false);
  });

  it("says why it is off beside Wi-Fi only, where iOS cannot keep to it", async () => {
    mockStaysOnWifi.mockReturnValue(false);
    render(<SystemUploadsRow />);
    expect(await screen.findByText("Off while “Wi-Fi only” is on")).toBeTruthy();
    expect(screen.getByTestId("backup-system-uploads-switch").props.value).toBe(false);
  });

  it("does not claim a no before the server was asked", async () => {
    settings({ autoBackup: true, hostUpload: { enabled: false, checkedAt: null } });
    render(<SystemUploadsRow />);
    expect((await screen.findByTestId("backup-system-uploads-switch")).props.value).toBe(false);
    expect(screen.queryByText("Not available for this workspace yet")).toBeNull();
  });

  it("leads to the phone's settings when only part of the library is open to us", async () => {
    mockLimited.mockResolvedValue(true);
    const open = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
    render(<SystemUploadsRow />);
    expect(await screen.findByText(/need access to your whole library/)).toBeTruthy();
    fireEvent.press(screen.getByTestId("backup-system-uploads"));
    expect(open).toHaveBeenCalled();
    open.mockRestore();
  });

  it("reads again when the user comes back from Settings", async () => {
    const listeners: ((s: "active") => void)[] = [];
    const real = AppState.addEventListener;
    AppState.addEventListener = ((_e: string, fn: never) => { listeners.push(fn); return { remove: jest.fn() }; }) as never;
    mockLimited.mockResolvedValue(true);
    render(<SystemUploadsRow />);
    await screen.findByText(/need access to your whole library/);
    mockLimited.mockResolvedValue(false);
    await act(async () => { for (const fn of listeners) fn("active"); });
    expect(await screen.findByTestId("backup-system-uploads-switch")).toBeTruthy();
    AppState.addEventListener = real;
  });

  it("is absent where the phone or the build cannot do it", async () => {
    mockAvailable.mockReturnValue(false);
    render(<SystemUploadsRow />);
    await act(async () => {});
    expect(screen.queryByTestId("backup-system-uploads")).toBeNull();
  });
});
