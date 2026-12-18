// Strix 2026-12-01 F51: the lock state the in-car surfaces (CarPlay browse,
// Siri search) consult, since they run outside AppLockGate's React tree.
const mockLock = { pin: false, bio: false, after: 60 };
jest.mock("./appLock", () => ({
  hasPin: jest.fn(async () => mockLock.pin),
  getLockAfter: jest.fn(async () => mockLock.after),
}));
jest.mock("./biometric", () => ({ getBiometricEnabled: jest.fn(async () => mockLock.bio) }));

import {
  appLockSessionSnapshot,
  reportAppInactive,
  isAppLockEngaged,
  onAppLockSessionChange,
  reportAppBackgrounded,
  reportAppLockGateOpen,
  __resetAppLockSessionForTests,
} from "./appLockSession";

beforeEach(() => {
  __resetAppLockSessionForTests();
  Object.assign(mockLock, { pin: false, bio: false, after: 60 });
});

describe("isAppLockEngaged", () => {
  it("is never engaged when no lock is configured", async () => {
    expect(await isAppLockEngaged()).toBe(false);
  });

  it("is engaged on a cold launch that never mounted the gate (CarPlay / Siri)", async () => {
    mockLock.pin = true;
    expect(await isAppLockEngaged()).toBe(true);
  });

  it("counts the pre-PIN biometric lock as a lock", async () => {
    mockLock.bio = true;
    expect(await isAppLockEngaged()).toBe(true);
  });

  it("opens with the gate and closes with it", async () => {
    mockLock.pin = true;
    reportAppLockGateOpen(true);
    expect(await isAppLockEngaged()).toBe(false);
    reportAppLockGateOpen(false);
    expect(await isAppLockEngaged()).toBe(true);
  });

  it("engages once the app has been in the background for Lock after", async () => {
    mockLock.pin = true;
    reportAppLockGateOpen(true);
    reportAppBackgrounded(1_000_000);
    expect(await isAppLockEngaged(1_000_000 + 59_999)).toBe(false);
    expect(await isAppLockEngaged(1_000_000 + 60_000)).toBe(true);
    // A clock set back while away never skips the lock.
    expect(await isAppLockEngaged(1_000_000 - 1)).toBe(true);
    reportAppBackgrounded(null);
    expect(await isAppLockEngaged(1_000_000 + 60_000)).toBe(false);
  });

  it("tells listeners when the background time runs out", async () => {
    jest.useFakeTimers();
    try {
      mockLock.pin = true;
      const seen = jest.fn();
      onAppLockSessionChange(seen);
      reportAppLockGateOpen(true);
      reportAppBackgrounded(Date.now());
      seen.mockClear();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(60_000);
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

// Bounty 2026-12-11: what src/filesProvider/appLock.ts hands the Files,
// Messages and share extensions and the Android file picker.
describe("appLockSessionSnapshot", () => {
  it("is closed and in front in a process that never mounted the gate", () => {
    expect(appLockSessionSnapshot()).toEqual({ open: false, awaySince: null });
  });

  it("carries the gate and the background time", () => {
    reportAppLockGateOpen(true);
    reportAppBackgrounded(1_000_000);
    expect(appLockSessionSnapshot()).toEqual({ open: true, awaySince: 1_000_000 });
    reportAppBackgrounded(null);
    expect(appLockSessionSnapshot()).toEqual({ open: true, awaySince: null });
  });

  it("counts from inactive until a real backgrounding gives a later time", () => {
    const seen = jest.fn();
    onAppLockSessionChange(seen);
    reportAppLockGateOpen(true);
    reportAppInactive(5_000);
    expect(appLockSessionSnapshot().awaySince).toBe(5_000);
    reportAppBackgrounded(5_400);
    expect(appLockSessionSnapshot().awaySince).toBe(5_400);
    reportAppBackgrounded(null);
    reportAppInactive(null);
    expect(appLockSessionSnapshot().awaySince).toBeNull();
    // gate, inactive, background, foreground, active: every one is told.
    expect(seen).toHaveBeenCalledTimes(5);
  });

  it("inactive alone never engages the in-car lock (F51 is unchanged)", async () => {
    mockLock.pin = true;
    reportAppLockGateOpen(true);
    reportAppInactive(1_000_000);
    expect(await isAppLockEngaged(1_000_000 + 3_600_000)).toBe(false);
  });
});
