const mockMem = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => (mockMem.has(k) ? mockMem.get(k)! : null)),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockMem.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockMem.delete(k); }),
}));
jest.mock("expo-local-authentication", () => ({}));

import { createHash } from "node:crypto";
import * as sodium from "react-native-libsodium";
import {
  clearAppLock, constantTimeEqual, getFailedTries, getLockAfter, hasPin, isValidPin, onAppLockChange, parsePinRecord,
  resetFailedTries, setBiometricUnlock, setLockAfter, setPin, verifyPin, DEFAULT_LOCK_AFTER, MAX_PIN_TRIES, PIN_KDF,
} from "./appLock";
import { getBiometricEnabled } from "./biometric";

// Under jest Argon2id runs in WASM (libsodium-wrappers-sumo), about 0.6 s at the
// real 64 MiB tier, and some tests below hash ten times. Run cheap parameters by
// default; the "real parameters" test restores them.
const REAL_KDF = { ...PIN_KDF };
const CHEAP_KDF = { opslimit: 1, memlimit: 1024 * 1024 };

/** The record the app wrote before Argon2id: `<salt hex>:<sha256(salt:pin) hex>`. */
function legacyRecord(pin: string, salt = "0123456789abcdef0123456789abcdef"): string {
  return `${salt}:${createHash("sha256").update(`${salt}:${pin}`).digest("hex")}`;
}

beforeEach(() => {
  mockMem.clear();
  Object.assign(PIN_KDF, CHEAP_KDF);
});
afterAll(() => Object.assign(PIN_KDF, REAL_KDF));

describe("appLock", () => {
  it("accepts only six digits", () => {
    expect(isValidPin("123456")).toBe(true);
    expect(isValidPin("12345")).toBe(false);
    expect(isValidPin("1234567")).toBe(false);
    expect(isValidPin("12345a")).toBe(false);
  });

  it("stores a salted hash, never the PIN", async () => {
    await setPin("482913");
    expect(await hasPin()).toBe(true);
    const stored = mockMem.get("dosya.applock.pin")!;
    expect(stored).not.toContain("482913");
    expect(stored).toMatch(/^v2\$argon2id\$1\$1048576\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  });

  it("salts every PIN, so the same PIN never stores the same record", async () => {
    await setPin("482913");
    const a = mockMem.get("dosya.applock.pin");
    await setPin("482913");
    expect(mockMem.get("dosya.applock.pin")).not.toBe(a);
  });

  it("hashes with libsodium's interactive Argon2id tier by default and verifies at it", async () => {
    expect(REAL_KDF).toEqual({ opslimit: 2, memlimit: 64 * 1024 * 1024 });
    await sodium.ready;
    expect(REAL_KDF).toEqual({ opslimit: sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE, memlimit: sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE });
    Object.assign(PIN_KDF, REAL_KDF);
    await setPin("482913");
    expect(mockMem.get("dosya.applock.pin")).toMatch(/^v2\$argon2id\$2\$67108864\$/);
    expect(await verifyPin("482913")).toEqual({ ok: true });
    expect(await verifyPin("482914")).toEqual({ ok: false, triesLeft: MAX_PIN_TRIES - 1 });
  });

  it("stores the Argon2id output of the PIN under the stored salt and parameters", async () => {
    await setPin("482913");
    const [, , ops, mem, salt, hash] = mockMem.get("dosya.applock.pin")!.split("$");
    await sodium.ready;
    const fromHex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
    const expected = sodium.crypto_pwhash(32, new TextEncoder().encode("482913"), fromHex(salt), Number(ops), Number(mem), sodium.crypto_pwhash_ALG_ARGON2ID13);
    expect(Buffer.from(expected).toString("hex")).toBe(hash);
  });

  it("still opens with a PIN set before Argon2id and upgrades its record on that unlock", async () => {
    mockMem.set("dosya.applock.pin", legacyRecord("482913"));
    expect(await verifyPin("482913")).toEqual({ ok: true });
    const upgraded = mockMem.get("dosya.applock.pin")!;
    expect(upgraded).toMatch(/^v2\$argon2id\$/);
    expect(upgraded).not.toContain(legacyRecord("482913"));
    // The upgraded record works and the old one is gone for good.
    expect(await verifyPin("482913")).toEqual({ ok: true });
    expect(await verifyPin("000000")).toEqual({ ok: false, triesLeft: MAX_PIN_TRIES - 1 });
  });

  it("a wrong PIN against a legacy record counts a try and leaves the record alone", async () => {
    const legacy = legacyRecord("482913");
    mockMem.set("dosya.applock.pin", legacy);
    expect(await verifyPin("000000")).toEqual({ ok: false, triesLeft: MAX_PIN_TRIES - 1 });
    expect(mockMem.get("dosya.applock.pin")).toBe(legacy);
  });

  it("the try limit holds for legacy records too", async () => {
    mockMem.set("dosya.applock.pin", legacyRecord("482913"));
    mockMem.set("dosya.applock.fails", String(MAX_PIN_TRIES));
    expect(await verifyPin("482913")).toEqual({ ok: false, triesLeft: 0 });
    expect(mockMem.get("dosya.applock.pin")).toBe(legacyRecord("482913"));
  });

  it("re-hashes a v2 record made with older parameters on the next unlock", async () => {
    await setPin("482913");
    Object.assign(PIN_KDF, { opslimit: 2, memlimit: 2 * 1024 * 1024 });
    expect(await verifyPin("482913")).toEqual({ ok: true });
    expect(mockMem.get("dosya.applock.pin")).toMatch(/^v2\$argon2id\$2\$2097152\$/);
  });

  it("an unknown or corrupt record never unlocks and still counts the try", async () => {
    const records = [
      "v3$scrypt$1$1048576$0123456789abcdef0123456789abcdef$" + "0".repeat(64),
      "v2$argon2i$1$1048576$0123456789abcdef0123456789abcdef$" + "0".repeat(64),
      "garbage",
      "",
      // In-range shape but parameters a tampered record could use to OOM the app.
      "v2$argon2id$2$4294967295$0123456789abcdef0123456789abcdef$" + "0".repeat(64),
      "v2$argon2id$0$1048576$0123456789abcdef0123456789abcdef$" + "0".repeat(64),
      // A legacy record with the hash cut short must not match a prefix.
      legacyRecord("482913").slice(0, 60),
    ];
    for (const r of records) {
      mockMem.clear();
      mockMem.set("dosya.applock.pin", r);
      const res = await verifyPin("482913");
      expect(res.ok).toBe(false);
      if (r !== "") expect(await getFailedTries()).toBe(1);
      expect(mockMem.get("dosya.applock.pin")).toBe(r);
    }
  });

  it("parses both record versions and rejects the rest", () => {
    expect(parsePinRecord(legacyRecord("482913"))?.kind).toBe("legacy-sha256");
    expect(parsePinRecord("v2$argon2id$2$67108864$" + "a".repeat(32) + "$" + "b".repeat(64))).toMatchObject({ kind: "argon2id", opslimit: 2, memlimit: 67108864 });
    expect(parsePinRecord("v2$argon2id$2$67108864$" + "a".repeat(32) + "$" + "b".repeat(63))).toBeNull();
    expect(parsePinRecord("v2$argon2id$2$67108864$" + "A".repeat(32) + "$" + "b".repeat(64))).toBeNull();
  });

  it("compares hashes byte for byte, including length", () => {
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([9, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
  });

  it("verifies the right PIN and rejects a wrong one", async () => {
    await setPin("482913");
    expect(await verifyPin("482913")).toEqual({ ok: true });
    expect(await verifyPin("000000")).toEqual({ ok: false, triesLeft: MAX_PIN_TRIES - 1 });
  });

  it("counts wrong tries across calls and resets on success", async () => {
    await setPin("482913");
    await verifyPin("000000");
    await verifyPin("000000");
    expect(await getFailedTries()).toBe(2);
    await verifyPin("482913");
    expect(await getFailedTries()).toBe(0);
  });

  it("reaches zero tries left at the limit", async () => {
    await setPin("482913");
    let last;
    for (let i = 0; i < MAX_PIN_TRIES; i++) last = await verifyPin("000000");
    expect(last).toEqual({ ok: false, triesLeft: 0 });
  });

  it("refuses even the right PIN once the limit is reached", async () => {
    await setPin("482913");
    mockMem.set("dosya.applock.fails", String(MAX_PIN_TRIES));
    expect(await verifyPin("482913")).toEqual({ ok: false, triesLeft: 0 });
  });

  it("a passed biometric check clears the wrong-try count", async () => {
    await setPin("482913");
    await verifyPin("000000");
    await resetFailedTries();
    expect(await getFailedTries()).toBe(0);
  });

  it("defaults Lock after to one minute and ignores unknown values", async () => {
    expect(await getLockAfter()).toBe(DEFAULT_LOCK_AFTER);
    await setLockAfter(0);
    expect(await getLockAfter()).toBe(0);
    mockMem.set("dosya.applock.after", "42");
    expect(await getLockAfter()).toBe(DEFAULT_LOCK_AFTER);
  });

  it("clearAppLock removes the PIN, biometric unlock, timer and try count", async () => {
    await setPin("482913");
    await setBiometricUnlock(true);
    await setLockAfter(300);
    await verifyPin("000000");
    await clearAppLock();
    expect(await hasPin()).toBe(false);
    expect(await getBiometricEnabled()).toBe(false);
    expect(await getLockAfter()).toBe(DEFAULT_LOCK_AFTER);
    expect(await getFailedTries()).toBe(0);
  });

  it("tells listeners about every change", async () => {
    const fn = jest.fn();
    const off = onAppLockChange(fn);
    await setPin("482913");
    await setLockAfter(900);
    await setBiometricUnlock(true);
    await clearAppLock();
    expect(fn).toHaveBeenCalledTimes(4);
    off();
    await setPin("111111");
    expect(fn).toHaveBeenCalledTimes(4);
  });
});
