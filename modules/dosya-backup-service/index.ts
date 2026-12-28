import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * Android's own backup worker, and the window it gives JS. The foreground
 * service half of the same native module is in src/backup/foregroundService.ts.
 *
 * The worker is WorkManager unique work (`WORKER_NAME`). It does nothing while
 * the app is in front; otherwise it loads the JS host inside its own process,
 * opens a window and waits for `workerWindowDone`, then enqueues itself again
 * and re-arms the new-photo trigger. It never starts a service.
 *
 * Every native function here is optional: a JS bundle can be newer than the
 * installed binary (an OTA update over an older build). Callers go through the
 * helpers, which report "no worker" there and on iOS.
 */
export const WORKER_NAME = "dosya-backup-worker";

export interface ScheduleWorkerOptions {
  requiresCharging: boolean;
  requiresUnmetered: boolean;
  requiresBatteryNotLow: boolean;
  initialDelayMinutes: number;
}

/** What started the worker: its own schedule, new photos or videos in the
 * library, or the phone booting. */
export type WorkerWindowSource = "periodic" | "media" | "boot";

/** `deadlineMs` and `openedAt` are epoch ms. */
export interface WorkerWindowEvent {
  deadlineMs: number;
  openedAt: number;
  charging: boolean;
  source: WorkerWindowSource;
}

/** `retry`: the window ended with work left that a later run can do. */
export type WorkerWindowResult = "ok" | "retry";

export interface BackupServiceNative {
  /**
   * Enqueues the unique work, keeping one that is already enqueued, and saves
   * the constraints natively: the worker and the boot receiver enqueue with
   * the saved ones when no JS is running.
   */
  scheduleWorker?(opts: ScheduleWorkerOptions): Promise<boolean>;
  /** Cancels the unique work, so nothing brings it back until the next
   * `scheduleWorker`. */
  cancelWorker?(): Promise<void>;
  /** Arms the one-shot trigger that runs the worker when the media library
   * changes. The worker arms it again after each run. */
  armMediaTrigger?(): Promise<boolean>;
  /** Milliseconds left in the open worker window, -1 outside one. */
  workerWindowRemainingMs?(): number;
  /** Ends the open worker window. A no-op when none is open. */
  workerWindowDone?(result: WorkerWindowResult): void;
  /** Whether a charger is connected, charging or not. */
  isPluggedIn?(): boolean;
  /** Buffered natively until the first listener: the window opens before the
   * JS bundle has run. */
  addListener(event: "onWorkerWindow", fn: (e: WorkerWindowEvent) => void): { remove(): void };
}

/** The native module, or null on iOS, in Expo Go and in Jest. Resolved on
 * use: the registry may not be populated when this file is first evaluated. */
export function backupServiceNative(): BackupServiceNative | null {
  if (Platform.OS !== "android") return null;
  return requireOptionalNativeModule<BackupServiceNative>("DosyaBackupService");
}

/** Whether this binary has its own worker. False means the caller keeps the
 * expo background task as its only scheduler. */
export function isBackupWorkerAvailable(): boolean {
  return typeof backupServiceNative()?.scheduleWorker === "function";
}

/** False without the native function, and when the work was not enqueued. */
export async function scheduleWorkerSafe(opts: ScheduleWorkerOptions): Promise<boolean> {
  try {
    return (await backupServiceNative()?.scheduleWorker?.(opts)) === true;
  } catch {
    return false;
  }
}

export async function cancelWorkerSafe(): Promise<void> {
  try {
    await backupServiceNative()?.cancelWorker?.();
  } catch {
    // Best effort: a run that still comes finds auto-backup off and ends.
  }
}

/** False without the native function, and when the trigger was not armed. */
export async function armMediaTriggerSafe(): Promise<boolean> {
  try {
    return (await backupServiceNative()?.armMediaTrigger?.()) === true;
  } catch {
    return false;
  }
}

/** Milliseconds left in the open worker window, -1 outside one and on a
 * binary without the function. */
export function workerWindowRemainingMsSafe(): number {
  try {
    const ms = backupServiceNative()?.workerWindowRemainingMs?.();
    return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : -1;
  } catch {
    return -1;
  }
}

/** Whether a charger is connected, whatever the battery does with it. Null
 * where nothing can say: iOS, and a binary without the function. */
export function isPluggedInSafe(): boolean | null {
  try {
    const on = backupServiceNative()?.isPluggedIn?.();
    return typeof on === "boolean" ? on : null;
  } catch {
    return null;
  }
}

/** Ends the open worker window; a no-op when there is none. */
export function workerWindowDoneSafe(result: WorkerWindowResult): void {
  try {
    backupServiceNative()?.workerWindowDone?.(result);
  } catch {
    // The window is already gone.
  }
}

/** A window the worker opened. Subscribes only on a binary that has the
 * worker: an older one does not declare the event. Returns the disposer. */
export function onWorkerWindow(fn: (e: WorkerWindowEvent) => void): () => void {
  try {
    const native = backupServiceNative();
    if (!native || typeof native.workerWindowDone !== "function") return () => undefined;
    const sub = native.addListener("onWorkerWindow", fn);
    return () => sub.remove();
  } catch {
    return () => undefined;
  }
}
