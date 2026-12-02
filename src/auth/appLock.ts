import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import * as sodium from "react-native-libsodium";
import { setBiometricEnabled } from "./biometric";

/**
 * The app PIN behind App lock.
 *
 * The PIN is the lock; Face ID / fingerprint is only a faster way past it, and
 * the PIN is what the lock screen falls back to when biometrics fail. So a
 * biometric unlock is only offered once a PIN exists (older installs that
 * turned biometrics on before PINs existed are asked to set one, see
 * AppLockGate).
 *
 * Only a hash of the PIN is stored, in the keychain / keystore. On the phone
 * the persisted wrong-try counter is what protects the PIN, wiping the lock
 * and signing out at MAX_PIN_TRIES (persisted so killing the app does not
 * reset it). The hash matters once the stored item leaves the phone (a backup
 * or a rooted dump): six digits are only a million guesses, which a salted
 * SHA-256 gives up in well under a second. So new PINs are hashed with
 * Argon2id, which makes every guess cost an attacker the same time and memory
 * it costs us once per unlock. See PIN_KDF and the record formats below.
 */

export const PIN_LENGTH = 6;
export const MAX_PIN_TRIES = 10;
/** Wrong tries from which the lock screen says how many are left. */
export const WARN_FROM_TRIES = 5;

/** "Lock after" choices, in seconds. 0 = every time the app leaves the foreground. */
export const LOCK_AFTER_OPTIONS = [0, 60, 300, 900, 3600] as const;
export type LockAfter = (typeof LOCK_AFTER_OPTIONS)[number];
export const DEFAULT_LOCK_AFTER: LockAfter = 60;

const PIN_KEY = "dosya.applock.pin";
const AFTER_KEY = "dosya.applock.after";
const FAILS_KEY = "dosya.applock.fails";

/**
 * Settings changes the lock from inside the tree AppLockGate guards, so the
 * gate re-reads its config on every change instead of only at launch.
 */
const listeners = new Set<() => void>();
export function onAppLockChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function changed(): void {
  for (const fn of listeners) fn();
}

/**
 * Argon2id cost for new PIN hashes: libsodium's INTERACTIVE tier (2 passes,
 * 64 MiB), the same tier the Vault passphrase uses. The Vault's device gate
 * measured it at 334 ms on the Samsung A06 we test on (SM-A065F, react-native-
 * libsodium, release build) and 130 ms on an iPhone 17 Pro. That is the top of
 * what an unlock should spend, which is why we did not go higher; halving the
 * memory is the first lever if a slower phone needs it. The parameters are
 * stored in every record, so changing them here re-hashes old records on
 * their next unlock instead of breaking them.
 *
 * Mutable only so tests can run cheaper parameters; nothing else writes it.
 */
export const PIN_KDF = { opslimit: 2, memlimit: 64 * 1024 * 1024 };

/*
 * Record formats under PIN_KEY:
 *
 *   v2$argon2id$<opslimit>$<memlimit>$<salt hex, 16 bytes>$<hash hex, 32 bytes>
 *   <salt hex, 16 bytes>:<sha256 hex>      legacy, written before v2
 *
 * Anything else, including a v2 record with parameters outside the bounds
 * below, fails closed: it never unlocks, and the try still counts, so the
 * person ends up at "Forgot PIN?" or the sign-out like any other lockout.
 */
const V2_PREFIX = "v2$argon2id$";
const SALT_BYTES = 16;
const HASH_BYTES = 32;
// A corrupt or tampered record must not make us ask libsodium for gigabytes
// (an out-of-memory kill on every launch) or a minutes-long hash.
const MAX_OPSLIMIT = 10;
const MAX_MEMLIMIT = 256 * 1024 * 1024;
// libsodium's own floor for Argon2id memory.
const MIN_MEMLIMIT = 8192;

const LEGACY_RE = /^([0-9a-f]{32}):([0-9a-f]{64})$/;
const V2_RE = /^v2\$argon2id\$(\d{1,2})\$(\d{1,10})\$([0-9a-f]{32})\$([0-9a-f]{64})$/;

export type PinRecord =
  | { kind: "argon2id"; opslimit: number; memlimit: number; salt: Uint8Array; hash: Uint8Array }
  | { kind: "legacy-sha256"; salt: string; hash: Uint8Array };

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Looks at every byte whatever the first difference, so how long a check
 * takes says nothing about how much of the hash a guess got right.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function parsePinRecord(stored: string): PinRecord | null {
  const v2 = V2_RE.exec(stored);
  if (v2) {
    const opslimit = Number(v2[1]);
    const memlimit = Number(v2[2]);
    if (opslimit < 1 || opslimit > MAX_OPSLIMIT || memlimit < MIN_MEMLIMIT || memlimit > MAX_MEMLIMIT) return null;
    return { kind: "argon2id", opslimit, memlimit, salt: fromHex(v2[3]), hash: fromHex(v2[4]) };
  }
  const legacy = LEGACY_RE.exec(stored);
  if (legacy) return { kind: "legacy-sha256", salt: legacy[1], hash: fromHex(legacy[2]) };
  return null;
}

/** Only called after isValidPin, so the PIN is ASCII digits and its bytes are its char codes. */
function pinBytes(pin: string): Uint8Array {
  return Uint8Array.from(pin, (c) => c.charCodeAt(0));
}

async function argon2id(pin: string, salt: Uint8Array, opslimit: number, memlimit: number): Promise<Uint8Array> {
  await sodium.ready;
  // Synchronous on the JS thread (a JSI call). PinPad has already drawn the
  // last dot and gone busy by now: the SecureStore reads before this are
  // native round trips that let React commit first.
  return new Uint8Array(sodium.crypto_pwhash(HASH_BYTES, pinBytes(pin), salt, opslimit, memlimit, sodium.crypto_pwhash_ALG_ARGON2ID13));
}

async function newPinRecord(pin: string): Promise<string> {
  await sodium.ready;
  const salt = new Uint8Array(sodium.randombytes_buf(SALT_BYTES));
  const { opslimit, memlimit } = PIN_KDF;
  const hash = await argon2id(pin, salt, opslimit, memlimit);
  return `${V2_PREFIX}${opslimit}$${memlimit}$${hex(salt)}$${hex(hash)}`;
}

/** The pre-v2 scheme, kept only to recognise PINs set before it. */
async function legacySha256(pin: string, salt: string): Promise<Uint8Array> {
  return fromHex(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}:${pin}`));
}

async function matches(pin: string, record: PinRecord): Promise<boolean> {
  if (record.kind === "argon2id") {
    return constantTimeEqual(await argon2id(pin, record.salt, record.opslimit, record.memlimit), record.hash);
  }
  return constantTimeEqual(await legacySha256(pin, record.salt), record.hash);
}

/** Re-hash on a successful unlock: legacy records, and v2 ones made with other parameters. */
function isOutdated(record: PinRecord): boolean {
  return record.kind !== "argon2id" || record.opslimit !== PIN_KDF.opslimit || record.memlimit !== PIN_KDF.memlimit;
}

export function isValidPin(pin: string): boolean {
  return pin.length === PIN_LENGTH && /^\d+$/.test(pin);
}

export async function hasPin(): Promise<boolean> {
  return (await SecureStore.getItemAsync(PIN_KEY)) !== null;
}

export async function setPin(pin: string): Promise<void> {
  if (!isValidPin(pin)) throw new Error("invalid pin");
  await SecureStore.setItemAsync(PIN_KEY, await newPinRecord(pin));
  await SecureStore.deleteItemAsync(FAILS_KEY);
  changed();
}

export async function getFailedTries(): Promise<number> {
  const n = Number(await SecureStore.getItemAsync(FAILS_KEY));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** A passed biometric check proves the owner as well as the PIN does. */
export async function resetFailedTries(): Promise<void> {
  await SecureStore.deleteItemAsync(FAILS_KEY);
}

export type PinCheck =
  | { ok: true }
  /** `triesLeft` 0 means the caller must wipe the lock and sign out. */
  | { ok: false; triesLeft: number };

export async function verifyPin(pin: string): Promise<PinCheck> {
  const stored = await SecureStore.getItemAsync(PIN_KEY);
  if (!stored) return { ok: false, triesLeft: 0 };
  // A kill between counting the last try and the wipe must not leave one more guess.
  if ((await getFailedTries()) >= MAX_PIN_TRIES) return { ok: false, triesLeft: 0 };
  const record = parsePinRecord(stored);
  if (record && isValidPin(pin) && (await matches(pin, record))) {
    await SecureStore.deleteItemAsync(FAILS_KEY);
    if (isOutdated(record)) {
      // Upgrade in place. Overwriting the one item is what deletes the old
      // hash, so there is never a moment with no PIN stored. If the write
      // fails the old record stays, still verifies, and we retry next unlock.
      try {
        await SecureStore.setItemAsync(PIN_KEY, await newPinRecord(pin));
      } catch {
        /* the unlock itself already succeeded */
      }
    }
    return { ok: true };
  }
  const fails = (await getFailedTries()) + 1;
  await SecureStore.setItemAsync(FAILS_KEY, String(fails));
  return { ok: false, triesLeft: Math.max(0, MAX_PIN_TRIES - fails) };
}

export async function getLockAfter(): Promise<LockAfter> {
  const raw = await SecureStore.getItemAsync(AFTER_KEY);
  const n = Number(raw);
  return raw !== null && (LOCK_AFTER_OPTIONS as readonly number[]).includes(n) ? (n as LockAfter) : DEFAULT_LOCK_AFTER;
}

export async function setLockAfter(seconds: LockAfter): Promise<void> {
  await SecureStore.setItemAsync(AFTER_KEY, String(seconds));
  changed();
}

export async function setBiometricUnlock(on: boolean): Promise<void> {
  await setBiometricEnabled(on);
  changed();
}

/**
 * Turn App lock off entirely: PIN, biometric unlock, timer and the wrong-try
 * count. Used by "Turn off App lock", "Forgot PIN?", the last wrong try and
 * sign-out (a PIN belongs to the person who set it, so the next sign-in on
 * this phone starts without one).
 */
export async function clearAppLock(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(PIN_KEY),
    SecureStore.deleteItemAsync(AFTER_KEY),
    SecureStore.deleteItemAsync(FAILS_KEY),
    setBiometricEnabled(false),
  ]);
  changed();
}
