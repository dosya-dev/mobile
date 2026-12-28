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

/** What the worker did by itself in the run a window belongs to, before it
 * loaded JS. Counts of files, and how long it took. */
export interface NativePassReport {
  uploaded: number;
  /** Already in the workspace, so not sent. */
  deduped: number;
  failed: number;
  /** Put off without a charge. */
  waited: number;
  /** New photos and videos added to the ledger. */
  discovered: number;
  ms: number;
}

/** `deadlineMs` and `openedAt` are epoch ms. */
export interface WorkerWindowEvent {
  deadlineMs: number;
  openedAt: number;
  charging: boolean;
  source: WorkerWindowSource;
  /** Absent on a binary without the native pass, and when it did not run. */
  nativePass?: NativePassReport;
}

/**
 * Everything the worker needs to back up without JS. Written by JS, kept
 * encrypted by the native side, and read only by a worker that knows its `v`.
 * Without one the worker does what it did before: it loads JS every run.
 */
export interface WorkerConfig {
  v: 1;
  /** No trailing slash. */
  apiBaseUrl: string;
  workspaceId: string;
  workspaceName: string;
  /** The finished folder name under "Mobile Backup" (deviceFolderName). The
   * worker never works one out: a second answer would split the backup. */
  deviceFolderName: string;
  /** Absolute path of backup.db (androidLedgerPath). */
  ledgerPath: string;
  filters: {
    mediaTypes: ("photo" | "video")[];
    /** MediaStore bucket ids. Null: every album. Empty: none. */
    albumIds: string[] | null;
    /** Capture time in Unix seconds; older photos and videos are left out. */
    dateFloor: number | null;
    maxBytes: number | null;
  };
  /**
   * The worker's own linked session, a child of the app's: the two never
   * refresh the same token, so neither can sign the other out. The worker
   * renews the pair by itself and JS never reads it back.
   *
   * Null, in what JS writes, keeps the pair the worker has if it is the same
   * user's: JS has only the one it was just given, and an old one would end
   * the session. A pair replaces whatever is there.
   */
  session: WorkerSession | null;
  userId: string;
  /** The installation id, sent as X-Dosya-Device. */
  deviceId: string;
  /** The user's rules for a run, checked again when it starts: the work may
   * have been enqueued under earlier ones. */
  requiresUnmetered: boolean;
  requiresCharging: boolean;
  /** Off the charger, below this nothing runs. */
  minBatteryPercent: number;
}

export interface WorkerSession {
  access: string;
  refresh: string;
}

export interface WorkerConfigInput {
  apiBaseUrl: string;
  /** Where a run backs up to, in order (resolveBackupDestinations). */
  destinations: { id: string; name: string }[];
  deviceFolderName: string;
  ledgerPath: string | null;
  filters: { mediaTypes: ("photo" | "video")[]; albumMode: "all" | "include"; albumIds: string[]; dateFloor: number | null; maxBytes: number | null };
  /** A linked session minted just now, null to keep the one that is there. */
  session: WorkerSession | null;
  userId: string | null;
  deviceId: string;
  wifiOnly: boolean;
  chargingOnly: boolean;
  minBatteryPercent: number;
}

/** Whether the worker has a session it can use, and, once the server has ended
 * it, when it noticed (epoch ms). Without one JS has to mint another. */
export interface WorkerSessionState {
  present: boolean;
  endedAt: number | null;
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
  /**
   * Stores a WorkerConfig, encrypted; resolves once it is on disk. From then
   * on a run backs up without JS as far as it can.
   */
  setWorkerConfig?(json: string): Promise<void>;
  clearWorkerConfig?(): Promise<void>;
  workerConfigPresent?(): boolean;
  workerSessionState?(): Promise<WorkerSessionState>;
  /** See ledgerHandoffSafe in ledgerHandoff.ts. */
  ledgerHandoff?(): Promise<void>;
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

/** Whether this binary's worker can back up without JS. It takes all of them:
 * a config that could not be taken away again would outlive a sign-out, a
 * session nobody could ask about would never be replaced, and without the
 * handoff the worker and JS could have the ledger open together. */
export function isWorkerConfigSupported(): boolean {
  try {
    const native = backupServiceNative();
    return typeof native?.setWorkerConfig === "function" && typeof native.clearWorkerConfig === "function"
      && typeof native.workerSessionState === "function" && typeof native.ledgerHandoff === "function";
  } catch {
    return false;
  }
}

/**
 * The config for the current account and settings, or null when the worker has
 * to leave its runs to JS: something is missing, or the backup goes to more
 * than one workspace (the worker knows only one, and the others would then be
 * backed up once a day instead of every run). On null, clear the stored one.
 */
export function buildWorkerConfig(input: WorkerConfigInput): WorkerConfig | null {
  const { filters: f, destinations, userId, ledgerPath } = input;
  if (destinations.length !== 1 || !userId || !ledgerPath) return null;
  const apiBaseUrl = input.apiBaseUrl.replace(/\/+$/, "");
  const [workspace] = destinations;
  if (!apiBaseUrl || !workspace.id || !input.deviceFolderName || !input.deviceId || f.mediaTypes.length === 0) return null;
  return {
    v: 1,
    apiBaseUrl,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    deviceFolderName: input.deviceFolderName,
    ledgerPath,
    filters: {
      mediaTypes: [...f.mediaTypes],
      albumIds: f.albumMode === "include" ? [...f.albumIds] : null,
      dateFloor: f.dateFloor,
      maxBytes: f.maxBytes,
    },
    session: input.session ? { access: input.session.access, refresh: input.session.refresh } : null,
    userId,
    deviceId: input.deviceId,
    requiresUnmetered: input.wifiOnly,
    requiresCharging: input.chargingOnly,
    minBatteryPercent: input.minBatteryPercent,
  };
}

/** False when it was not stored: an older binary, iOS, or a failed write. */
export async function setWorkerConfigSafe(config: WorkerConfig): Promise<boolean> {
  if (!isWorkerConfigSupported()) return false;
  try {
    await backupServiceNative()?.setWorkerConfig?.(JSON.stringify(config));
    return true;
  } catch {
    return false;
  }
}

/** False when a config may still be there. True where there never is one. */
export async function clearWorkerConfigSafe(): Promise<boolean> {
  try {
    await backupServiceNative()?.clearWorkerConfig?.();
    return true;
  } catch {
    return false;
  }
}

export function workerConfigPresentSafe(): boolean {
  try {
    return backupServiceNative()?.workerConfigPresent?.() === true;
  } catch {
    return false;
  }
}

/** Null where nothing can say (iOS, an older binary, a failed read): no reason
 * to mint a session. `present: false` is one. */
export async function workerSessionStateSafe(): Promise<WorkerSessionState | null> {
  try {
    const s = (await backupServiceNative()?.workerSessionState?.()) as Partial<WorkerSessionState> | null | undefined;
    if (typeof s?.present !== "boolean") return null;
    return { present: s.present, endedAt: typeof s.endedAt === "number" ? s.endedAt : null };
  } catch {
    return null;
  }
}

/** The event's native pass with every count a whole number from 0 up; null
 * when there was none. */
export function readNativePass(e: Pick<WorkerWindowEvent, "nativePass">): NativePassReport | null {
  const p = e.nativePass as Partial<Record<keyof NativePassReport, unknown>> | null | undefined;
  if (!p || typeof p !== "object") return null;
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
  return { uploaded: n(p.uploaded), deduped: n(p.deduped), failed: n(p.failed), waited: n(p.waited), discovered: n(p.discovered), ms: n(p.ms) };
}
