import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

interface DosyaBackupServiceModule {
  /** Newer binaries answer false when no Activity is in front or the system
   * refused the start; older ones answer nothing. */
  start(text: string): boolean | void;
  update(text: string, percent: number): void;
  stop(): void;
}

/**
 * Android-only. Present in dev-client / release builds that include the local
 * module; absent in Expo Go and on iOS.
 *
 * Android stops a backup shortly after the screen locks unless a foreground
 * service is running, which is why a long first backup used to die in the
 * user's pocket. iOS has no equivalent: there the engine relies on
 * BGTaskScheduler plus the Live Activity.
 *
 * Every call here is best-effort. A backup must never fail because a
 * notification could not be shown - if POST_NOTIFICATIONS is denied the service
 * still runs, the user just does not see the progress.
 */
/** Resolved on use, not at import: the native registry is not guaranteed to be
 * populated when this module is first evaluated. */
function nativeModule(): DosyaBackupServiceModule | null {
  if (Platform.OS !== "android") return null;
  return requireOptionalNativeModule<DosyaBackupServiceModule>("DosyaBackupService");
}

/** True when a locked screen will not kill an in-progress backup. */
export function isBackupServiceAvailable(): boolean {
  return nativeModule() != null;
}

/** How long a run may last before its notification appears. */
export const SERVICE_START_DELAY_MS = 4_000;

/**
 * Whether a service may be STARTED right now. Android refuses a foreground
 * service start from the background (the exemptions do not cover a worker
 * wake), and a start it does let through from a headless process raises a
 * "Backing up" notification with nobody to take it down. So a start is only
 * ever asked for while the app is on screen; a run that began in the
 * foreground and then left it is covered by flushPendingBackupService, which
 * fires on the way out.
 */
function canStartFromHere(): boolean {
  return AppState.currentState === "active";
}

let started = false;
let pendingStart: ReturnType<typeof setTimeout> | null = null;
let pendingText: string | null = null;

function clearPendingStart(): void {
  if (pendingStart) clearTimeout(pendingStart);
  pendingStart = null;
  pendingText = null;
}

/**
 * Start the service only if the run is still going after a short wait.
 *
 * A run begins with a check for new files, and one starts on its own every
 * time the app comes to the front or the library changes. Most find nothing
 * and end within a second or two; each one used to raise the "Looking for new
 * photos" notification and take it down again, which users read as backup
 * starting and stopping for no reason. A check that outlasts the wait still
 * gets the service (and its protection once the screen locks), and uploads
 * start it at once - see updateBackupService.
 */
export function startBackupServiceSoon(text: string, delayMs: number = SERVICE_START_DELAY_MS): void {
  if (started) return;
  if (!canStartFromHere()) return; // a headless or backgrounded run: no service, no notification
  clearPendingStart();
  pendingText = text;
  pendingStart = setTimeout(() => {
    const t = pendingText;
    clearPendingStart();
    if (t != null) startBackupService(t);
  }, delayMs);
}

/** Bring a waiting start forward: the app is leaving the foreground, after which Android refuses one. */
export function flushPendingBackupService(): void {
  const t = pendingText;
  if (pendingStart == null || t == null) return;
  clearPendingStart();
  startBackupService(t);
}

export function startBackupService(text: string): void {
  clearPendingStart();
  started = true;
  try {
    // A refused start leaves nothing running to update, so later progress
    // asks for a start again rather than posting to a service that is not there.
    if (nativeModule()?.start(text) === false) started = false;
  } catch {
    // Not linked, or the OS refused - the backup carries on regardless.
  }
}

/** `progress` is 0..1; the notification wants a whole percentage. */
export function updateBackupService(text: string, progress: number): void {
  const pct = Math.max(0, Math.min(100, Math.round((Number.isFinite(progress) ? progress : 0) * 100)));
  // Progress means files are moving: the service must be up now, whether its
  // delayed start has fired yet or not. Not from the background, though: the
  // native `update` posts the notification whether or not a service is
  // running, and a headless run has no service to attach it to.
  if (!started) {
    if (!canStartFromHere()) return;
    startBackupService(text);
    if (!started) return; // refused: there is no notification to update
  }
  try {
    nativeModule()?.update(text, pct);
  } catch {
    // See above.
  }
}

export function stopBackupService(): void {
  clearPendingStart();
  started = false;
  try {
    nativeModule()?.stop();
  } catch {
    // See above.
  }
}
