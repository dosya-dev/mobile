import { getLockAfter, hasPin } from "./appLock";
import { getBiometricEnabled } from "./biometric";

/**
 * Whether App lock is currently holding the stored session closed, for the
 * surfaces that spend that session OUTSIDE the React tree AppLockGate wraps:
 * the CarPlay browse scene and the Siri voice search (src/incar). Without
 * this they restored the session from the keychain and listed folder and
 * audio names, and played them, while the phone sat at the PIN pad
 * (Strix 2026-12-01, F51).
 *
 * AppLockGate is the only thing that can open the lock, so it reports here:
 * whether its phase is "open", and when the app went to the background (the
 * gate only re-locks on the way BACK, so a phone in a pocket past its "Lock
 * after" time still has an "open" gate). A process that never mounted the
 * gate - a CarPlay or Siri cold launch - has never been unlocked, so it is
 * locked whenever a lock is configured.
 */
let gateOpen = false;
let backgroundedAt: number | null = null;
let inactiveAt: number | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<() => void>();

/** Fires whenever the gate opens, closes or the app changes foreground state. */
export function onAppLockSessionChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function changed(): void {
  for (const fn of listeners) fn();
}

/** AppLockGate: its phase became "open" (true) or anything else (false). */
export function reportAppLockGateOpen(open: boolean): void {
  if (gateOpen === open) return;
  gateOpen = open;
  changed();
}

/** AppLockGate: the app went to the background at `at`, or came back (null). */
export function reportAppBackgrounded(at: number | null): void {
  backgroundedAt = at;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  // Nothing else happens when "Lock after" runs out in the background, so a
  // connected car is told then, and can take its listing down.
  if (at !== null) {
    void getLockAfter().then((seconds) => {
      if (backgroundedAt !== at) return;
      expiryTimer = setTimeout(() => {
        expiryTimer = null;
        changed();
      }, seconds * 1000);
    }).catch(() => {});
  }
  changed();
}

/**
 * AppLockGate: the open app stopped being the active one at `at` (the app
 * switcher, Control Centre, a system sheet), or is active again (null).
 *
 * Only the snapshot below uses it. On iOS an app swiped away from the app
 * switcher is killed while still "inactive" and JS never hears "background",
 * so without this the Files, Messages and share extensions would be left with
 * an "open, in the foreground" state that no later launch may ever correct.
 */
export function reportAppInactive(at: number | null): void {
  if (inactiveAt === at) return;
  inactiveAt = at;
  changed();
}

/**
 * What the gate last reported, for src/filesProvider/appLock.ts to hand to the
 * native surfaces that run in other processes (iOS extensions) or while this
 * runtime is down (the Android DocumentsProvider). They cannot ask
 * isAppLockEngaged, so they get the two facts and do the clock arithmetic
 * themselves: is the gate open, and since when has the app been away.
 */
export function appLockSessionSnapshot(): { open: boolean; awaySince: number | null } {
  return { open: gateOpen, awaySince: backgroundedAt ?? inactiveAt };
}

/**
 * True while something outside the React tree must not use the session:
 * a PIN (or the pre-PIN biometric lock) is configured and the gate is not
 * open, or it is open but the app has been in the background at least as
 * long as "Lock after" - the gate will lock the moment the phone app returns,
 * so the car must not keep reading in the meantime.
 */
export async function isAppLockEngaged(now: number = Date.now()): Promise<boolean> {
  const [pin, bio] = await Promise.all([hasPin(), getBiometricEnabled()]);
  if (!pin && !bio) return false;
  if (!gateOpen) return true;
  if (backgroundedAt === null) return false;
  const away = now - backgroundedAt;
  // Negative = the clock was set back; never let that skip the lock (as the gate).
  return away < 0 || away >= (await getLockAfter()) * 1000;
}

/** Test seam: back to a freshly launched process. */
export function __resetAppLockSessionForTests(): void {
  gateOpen = false;
  backgroundedAt = null;
  inactiveAt = null;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  listeners.clear();
}
