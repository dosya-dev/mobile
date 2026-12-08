// Strix 2026-12-01 F51: the lock state the in-car surfaces (CarPlay browse,
// Siri search) consult, since they run outside AppLockGate's React tree.
const mockLock = { pin: false, bio: false, after: 60 };
jest.mock("./appLock", () => ({
  hasPin: jest.fn(async () => mockLock.pin),
  getLockAfter: jest.fn(async () => mockLock.after),
}));
jest.mock("./biometric", () => ({ getBiometricEnabled: jest.fn(async () => mockLock.bio) }));

import {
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
