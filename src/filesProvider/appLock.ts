import { getLockAfter, hasPin, onAppLockChange } from "@/auth/appLock";
import { getBiometricEnabled } from "@/auth/biometric";
import { appLockSessionSnapshot, onAppLockSessionChange } from "@/auth/appLockSession";
import { nativeModule, type FilesProviderNative } from "./link";

/**
 * App lock for the surfaces that spend the linked session outside this
 * runtime: the iOS Files location, the Messages and share extensions
 * (targets/), and the Android DocumentsProvider
 * (modules/dosya-files-provider/android).
 *
 * AppLockGate only wraps the React tree, so those kept browsing, downloading,
 * deleting and making share links while the app itself sat at the PIN pad
 * (bounty report 2026-12-11; the same hole Strix F51 closed for CarPlay and
 * Siri in src/auth/appLockSession.ts). They are other processes, or run while
 * this runtime is down, so they cannot ask isAppLockEngaged. And "Lock after"
 * runs out while the app is suspended, when nothing here runs either. So the
 * native side is handed the facts and works out the answer from the clock when
 * it is asked for something: is a lock set, is the gate open, since when has
 * the app been away, and how long "Lock after" is.
 *
 * Nothing here touches the linked session itself, and the app's own session
 * (uploads, camera backup) is not involved at all.
 */
export interface SharedAppLockState {
  /** A PIN, or the pre-PIN biometric lock, is set. */
  enabled: boolean;
  /** AppLockGate is showing the app. False in a process that never mounted it. */
  open: boolean;
  /** "Lock after", seconds. */
  lockAfter: number;
  /** When the open app left the foreground (ms since 1970); null while in front. */
  awaySince: number | null;
}

interface LockConfig {
  enabled: boolean;
  lockAfter: number;
}

let config: LockConfig | null = null;
let lastWritten: string | null = null;
let installed: (() => void) | null = null;

async function readConfig(): Promise<LockConfig> {
  const [pin, bio, lockAfter] = await Promise.all([hasPin(), getBiometricEnabled(), getLockAfter()]);
  return { enabled: pin || bio, lockAfter };
}

/**
 * Synchronous on purpose: this runs as the app leaves the foreground, and an
 * await on the keychain there may not come back before iOS suspends us. The
 * config is read ahead of time and on every change instead.
 */
function publish(override?: FilesProviderNative | null): void {
  if (!config) return;
  const native = nativeModule(override);
  if (!native?.setAppLock) return;
  const state: SharedAppLockState = { ...config, ...appLockSessionSnapshot() };
  const json = JSON.stringify(state);
  try {
    if (json === lastWritten) {
      // Nothing to write. If "Lock after" has just run out with the runtime
      // still alive (appLockSession's timer), the native side already knows by
      // the clock; ask Files and the pickers to look again so they show it.
      const { enabled, open, awaySince, lockAfter } = state;
      if (enabled && open && awaySince !== null && Date.now() - awaySince >= lockAfter * 1000) {
        void native.signalChanges().catch(() => {});
      }
      return;
    }
    native.setAppLock(json);
    lastWritten = json;
  } catch (e) {
    // Best-effort, like everything in link.ts: never break the gate over it.
    console.warn("[filesProvider] app lock", e instanceof Error ? e.message : e);
  }
}

async function refresh(override?: FilesProviderNative | null): Promise<void> {
  try {
    config = await readConfig();
  } catch {
    // Unreadable keychain: keep what we had. With nothing at all, say nothing;
    // the native side then keeps its last answer.
    return;
  }
  publish(override);
}

/**
 * Start reporting the lock to the native side. Called once at module scope
 * (index.js), before any UI mounts: a launch that never mounts the gate (a
 * background task, CarPlay) still replaces the previous process's "open" with
 * "not open", which is what the next real launch will be.
 */
export function installAppLockForExtensions(override?: FilesProviderNative | null): () => void {
  if (installed) return installed;
  const offSession = onAppLockSessionChange(() => publish(override));
  const offConfig = onAppLockChange(() => void refresh(override));
  void refresh(override);
  installed = () => {
    offSession();
    offConfig();
    installed = null;
  };
  return installed;
}

/** Test hook. */
export function __resetAppLockForExtensions(): void {
  installed?.();
  installed = null;
  config = null;
  lastWritten = null;
}
