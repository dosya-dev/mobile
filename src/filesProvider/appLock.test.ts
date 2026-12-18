// Bounty report 2026-12-11: App lock only gated the React tree, so the Files
// location, the Messages and share extensions and the Android DocumentsProvider
// kept working at the PIN pad. This is the state the app hands them.
const mockLock = { pin: false, bio: false, after: 60 };
const mockConfigListeners = new Set<() => void>();
jest.mock("@/auth/appLock", () => ({
  hasPin: jest.fn(async () => mockLock.pin),
  getLockAfter: jest.fn(async () => mockLock.after),
  onAppLockChange: (fn: () => void) => {
    mockConfigListeners.add(fn);
    return () => mockConfigListeners.delete(fn);
  },
}));
jest.mock("@/auth/biometric", () => ({ getBiometricEnabled: jest.fn(async () => mockLock.bio) }));
jest.mock("@/api", () => ({ apiRequest: jest.fn(), API_BASE_URL: "https://api.test" }));
jest.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => null }));

import {
  reportAppBackgrounded,
  reportAppInactive,
  reportAppLockGateOpen,
  __resetAppLockSessionForTests,
} from "@/auth/appLockSession";
import { installAppLockForExtensions, __resetAppLockForExtensions, type SharedAppLockState } from "./appLock";
import type { FilesProviderNative } from "./link";

function fakeNative(withSetAppLock = true) {
  const written: SharedAppLockState[] = [];
  let signals = 0;
  const native: FilesProviderNative = {
    isSupported: () => true,
    storedUserId: () => null,
    writeSession: () => {},
    clearSession: () => {},
    registerDomain: async () => true,
    removeDomain: async () => true,
    signalChanges: async () => { signals += 1; return true; },
    ...(withSetAppLock ? { setAppLock: (json: string) => { written.push(JSON.parse(json)); } } : {}),
  };
  return { native, written, last: () => written[written.length - 1], signals: () => signals };
}

/** Let the config read (three mocked keychain reads) land. */
async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function configChanged() {
  for (const fn of mockConfigListeners) fn();
}

beforeEach(() => {
  __resetAppLockForExtensions();
  __resetAppLockSessionForTests();
  mockConfigListeners.clear();
  Object.assign(mockLock, { pin: false, bio: false, after: 60 });
});

describe("installAppLockForExtensions", () => {
  it("reports no lock for someone who never set one, and never asks Files to refresh", async () => {
    const { native, written, signals } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    expect(written).toEqual([{ enabled: false, open: false, lockAfter: 60, awaySince: null }]);
    reportAppLockGateOpen(true);
    expect(written[1]).toEqual({ enabled: false, open: true, lockAfter: 60, awaySince: null });
    expect(signals()).toBe(0);
  });

  it("a cold start reports the gate closed before anything unlocks it", async () => {
    mockLock.pin = true;
    const { native, written } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    expect(written).toEqual([{ enabled: true, open: false, lockAfter: 60, awaySince: null }]);
  });

  it("counts the pre-PIN biometric lock as a lock", async () => {
    mockLock.bio = true;
    const { native, last } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    expect(last().enabled).toBe(true);
  });

  it("follows the gate open and closed", async () => {
    mockLock.pin = true;
    const { native, last } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    reportAppLockGateOpen(true);
    expect(last()).toEqual({ enabled: true, open: true, lockAfter: 60, awaySince: null });
    reportAppLockGateOpen(false);
    expect(last().open).toBe(false);
  });

  it("hands over when the app left the foreground, in the same tick", async () => {
    mockLock.pin = true;
    mockLock.after = 300;
    const { native, last } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    reportAppLockGateOpen(true);
    // No await between the report and the assertion: iOS may suspend the app
    // before a promise made on the way to the background resolves.
    reportAppBackgrounded(1_000_000);
    expect(last()).toEqual({ enabled: true, open: true, lockAfter: 300, awaySince: 1_000_000 });
    reportAppBackgrounded(null);
    expect(last().awaySince).toBeNull();
  });

  it("starts the clock when the app goes inactive, for a kill from the app switcher", async () => {
    mockLock.pin = true;
    const { native, last } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    reportAppLockGateOpen(true);
    reportAppInactive(2_000_000);
    expect(last().awaySince).toBe(2_000_000);
    // A real backgrounding takes over with its own, later time.
    reportAppBackgrounded(2_000_500);
    expect(last().awaySince).toBe(2_000_500);
    reportAppBackgrounded(null);
    reportAppInactive(null);
    expect(last().awaySince).toBeNull();
  });

  it("re-reads the settings when the lock is turned on, off or retimed", async () => {
    const { native, last } = fakeNative();
    installAppLockForExtensions(native);
    await settle();
    reportAppLockGateOpen(true);
    mockLock.pin = true;
    mockLock.after = 0;
    configChanged();
    await settle();
    expect(last()).toEqual({ enabled: true, open: true, lockAfter: 0, awaySince: null });
    mockLock.pin = false;
    configChanged();
    await settle();
    expect(last().enabled).toBe(false);
  });

  it("asks Files to look again when Lock after runs out with the runtime alive", async () => {
    jest.useFakeTimers();
    try {
      mockLock.pin = true;
      const { native, written, signals } = fakeNative();
      installAppLockForExtensions(native);
      await settle();
      reportAppLockGateOpen(true);
      reportAppBackgrounded(Date.now());
      await settle();
      const writes = written.length;
      jest.advanceTimersByTime(60_000);
      // The record is unchanged (the native side reads the clock itself)...
      expect(written.length).toBe(writes);
      // ...but the pickers are told to look.
      expect(signals()).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("does nothing on a build whose native module predates setAppLock", async () => {
    mockLock.pin = true;
    const { native, signals } = fakeNative(false);
    installAppLockForExtensions(native);
    await settle();
    expect(() => reportAppLockGateOpen(true)).not.toThrow();
    expect(signals()).toBe(0);
  });

  it("does nothing without the native module (Expo Go, jest)", async () => {
    installAppLockForExtensions(null);
    await settle();
    expect(() => reportAppLockGateOpen(true)).not.toThrow();
  });

  it("a native failure never reaches the gate", async () => {
    mockLock.pin = true;
    const { native } = fakeNative();
    native.setAppLock = () => { throw new Error("defaults unavailable"); };
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    installAppLockForExtensions(native);
    await settle();
    expect(() => reportAppLockGateOpen(true)).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("installs once", async () => {
    const { native, written } = fakeNative();
    const off = installAppLockForExtensions(native);
    expect(installAppLockForExtensions(native)).toBe(off);
    await settle();
    expect(written).toHaveLength(1);
  });
});
