const mockNative = { start: jest.fn(), update: jest.fn(), stop: jest.fn() };
let mockNativePresent = true;
jest.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: jest.fn(() => (mockNativePresent ? mockNative : null)),
}));

import { AppState, Platform } from "react-native";
import {
  startBackupService, startBackupServiceSoon, flushPendingBackupService, updateBackupService, stopBackupService,
  isBackupServiceAvailable, SERVICE_START_DELAY_MS,
} from "./foregroundService";

const setOS = (os: string) => { (Platform as unknown as { OS: string }).OS = os; };
const originalOS = Platform.OS;

const setAppState = (state: string) => { (AppState as unknown as { currentState: string }).currentState = state; };
const originalAppState = AppState.currentState;

beforeEach(() => {
  jest.clearAllMocks();
  mockNativePresent = true;
  setOS("android");
  setAppState("active");
});

afterAll(() => { setOS(originalOS); setAppState(originalAppState); });

describe("backup foreground service", () => {
  it("starts the native service on Android", () => {
    startBackupService("Backing up 12 items");
    expect(mockNative.start).toHaveBeenCalledWith("Backing up 12 items");
  });

  it("passes progress as a whole percentage", () => {
    updateBackupService("Backing up", 0.42);
    expect(mockNative.update).toHaveBeenCalledWith("Backing up", 42);
  });

  it("clamps progress into range", () => {
    updateBackupService("Backing up", 1.7);
    expect(mockNative.update).toHaveBeenCalledWith("Backing up", 100);
    updateBackupService("Backing up", -3);
    expect(mockNative.update).toHaveBeenCalledWith("Backing up", 0);
  });

  it("stops the service", () => {
    stopBackupService();
    expect(mockNative.stop).toHaveBeenCalled();
  });

  it("does nothing on iOS", () => {
    setOS("ios");
    startBackupService("x");
    updateBackupService("x", 0.5);
    stopBackupService();
    // iOS keeps a backup alive through BGTaskScheduler and the Live Activity;
    // a foreground service is an Android concept.
    expect(mockNative.start).not.toHaveBeenCalled();
    expect(mockNative.update).not.toHaveBeenCalled();
    expect(mockNative.stop).not.toHaveBeenCalled();
  });

  it("survives a missing native module (Expo Go)", () => {
    mockNativePresent = false;
    // A backup must never fail because a notification could not be shown.
    expect(() => startBackupService("x")).not.toThrow();
    expect(() => updateBackupService("x", 0.1)).not.toThrow();
    expect(() => stopBackupService()).not.toThrow();
  });

  it("survives the native call throwing", () => {
    mockNative.start.mockImplementation(() => { throw new Error("no permission"); });
    expect(() => startBackupService("x")).not.toThrow();
  });

  it("reports availability so callers can explain the limitation", () => {
    expect(isBackupServiceAvailable()).toBe(true);
    setOS("ios");
    expect(isBackupServiceAvailable()).toBe(false);
  });
});

// A run begins with a check, and a check starts on its own whenever the app
// comes to the front. Most find nothing and end at once: raising and dropping
// the notification for each one read as backup starting and stopping.
describe("a check does not raise the notification unless it lasts", () => {
  beforeEach(() => { jest.useFakeTimers(); stopBackupService(); jest.clearAllMocks(); });
  afterEach(() => { stopBackupService(); jest.useRealTimers(); });

  it("a check that ends quickly never starts the service", () => {
    startBackupServiceSoon("Looking for new photos");
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS - 100);
    stopBackupService();
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS);
    expect(mockNative.start).not.toHaveBeenCalled();
  });

  it("a check that lasts gets the service, once", () => {
    startBackupServiceSoon("Looking for new photos");
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS + 10);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.start).toHaveBeenCalledWith("Looking for new photos");
  });

  it("the first progress update starts it at once, and the delayed start does not fire a second time", () => {
    startBackupServiceSoon("Looking for new photos");
    updateBackupService("Backing up 3 items", 0.1);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.start).toHaveBeenCalledWith("Backing up 3 items");
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS * 2);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.update).toHaveBeenCalledWith("Backing up 3 items", 10);
  });

  it("leaving the foreground brings a waiting start forward, and does nothing when none is waiting", () => {
    flushPendingBackupService();
    expect(mockNative.start).not.toHaveBeenCalled();
    startBackupServiceSoon("Looking for new photos");
    flushPendingBackupService();
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS * 2);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
  });

  it("does not schedule a second start while the service is already up", () => {
    startBackupService("Backing up");
    startBackupServiceSoon("Looking for new photos");
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS * 2);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
  });
});

// Android refuses a foreground-service start from the background, and a
// start that does get through from a headless process raises a "Backing up"
// notification nothing ever takes down.
describe("no service is started from the background", () => {
  beforeEach(() => { jest.useFakeTimers(); stopBackupService(); jest.clearAllMocks(); });
  afterEach(() => { stopBackupService(); jest.useRealTimers(); });

  it("a headless run never schedules the delayed start", () => {
    setAppState("background");
    startBackupServiceSoon("Looking for new photos");
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS * 2);
    expect(mockNative.start).not.toHaveBeenCalled();
    // Nor is there anything to bring forward on the way out.
    flushPendingBackupService();
    expect(mockNative.start).not.toHaveBeenCalled();
  });

  it("a progress update from the background neither starts the service nor posts a notification", () => {
    setAppState("background");
    updateBackupService("Backing up 3 items", 0.1);
    expect(mockNative.start).not.toHaveBeenCalled();
    expect(mockNative.update).not.toHaveBeenCalled();
  });

  it("a service started in the foreground keeps taking progress after the app leaves it", () => {
    startBackupService("Backing up");
    setAppState("background");
    updateBackupService("Backing up 3 items", 0.5);
    expect(mockNative.update).toHaveBeenCalledWith("Backing up 3 items", 50);
  });

  it("the delayed start still fires for a run that began in the foreground", () => {
    startBackupServiceSoon("Looking for new photos");
    jest.advanceTimersByTime(SERVICE_START_DELAY_MS + 10);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
  });
});

describe("a start the native side refused", () => {
  beforeEach(() => { stopBackupService(); jest.clearAllMocks(); });

  it("is not counted as started, so the next progress update asks again in the foreground", () => {
    mockNative.start.mockReturnValueOnce(false);
    startBackupService("Backing up");
    mockNative.start.mockReturnValueOnce(true);
    updateBackupService("Backing up 2 items", 0.2);
    expect(mockNative.start).toHaveBeenCalledTimes(2);
    expect(mockNative.update).toHaveBeenCalledWith("Backing up 2 items", 20);
  });

  it("gets no progress update when the start it asked for was refused too", () => {
    mockNative.start.mockReturnValueOnce(false);
    updateBackupService("Backing up 2 items", 0.2);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.update).not.toHaveBeenCalled();
  });
});
