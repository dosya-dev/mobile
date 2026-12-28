import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

export type StageRequest = { localId: string; kind: "original" | "pairedVideo" };
/** `elapsedMs` is how long the export of this one file took. Binaries older
 * than this bundle do not report it; read it with a default. */
export type StagedFile = { localId: string; kind: "original" | "pairedVideo"; path: string; size: number; filename: string; mime: string; elapsedMs: number };
/**
 * `deadline`: the export was not started because the window would have
 * closed first. `network_required`: the original is not on the device and
 * the caller forbade downloading it. Neither says anything about the file.
 */
export type StageFailureReason = "unreadable" | "empty" | "nospace" | "budget" | "busy" | "deadline" | "network_required";
export type StageFailure = { localId: string; kind: "original" | "pairedVideo"; reason: StageFailureReason };
export type StageOptions = {
  /** Epoch ms. No export starts once now + its expected duration is past
   * this; the requests left over fail with reason `deadline`. */
  deadlineMs?: number;
  /** Default true. False makes a not-local resource fail fast with reason
   * `network_required` instead of waiting for an iCloud download. */
  allowNetwork?: boolean;
};
export type StageOutcome = { staged: StagedFile[]; failed: StageFailure[] };
export type Job = { jobId: string; path: string; url: string; headers: Record<string, string> };
export type JobState = { jobId: string; state: "queued" | "running" | "done" | "failed"; bytesSent: number; bytesTotal: number; httpStatus?: number; etag?: string; error?: string };
export type JobResult = { jobId: string; ok: boolean; httpStatus?: number; etag?: string; error?: string };
/** `charge`: the processing window iOS gives on a charger. `refresh`: the short
 * app-refresh window, enough for a settle. */
export type ChargeWindowKind = "charge" | "refresh";
/** `deadlineMs` and `openedAt` are epoch ms. iOS names no end for a processing
 * task, so the deadline is the native side's own cap until the expiration
 * handler moves it forward. */
export interface ChargeWindowEvent { kind: ChargeWindowKind; deadlineMs: number; openedAt: number }
/** iOS is taking the window back: `chargeWindowDone` is due within
 * `CHARGE_WINDOW_EXPIRY_GRACE_MS`. */
export interface ChargeWindowExpiringEvent { kind: ChargeWindowKind }
/** `local`: the original is on this device, so staging it needs no download. */
export interface AssetLocality { localId: string; local: boolean }
/**
 * What the photo library's upload extension needs to send files on its own.
 * Written to `HOST_CREDENTIALS_FILE` in the app group container, because the
 * extension runs in another process and cannot read the app's keychain.
 */
export interface HostCredentials {
  /** A token only the upload host accepts, never the session's own. */
  token: string;
  workspaceId: string;
  /** `HOST_UPLOAD_BASE_URL`, without a trailing slash. */
  baseUrl: string;
  /** The largest file one request may carry, in bytes. */
  maxBytes: number;
  wifiOnly: boolean;
  /** Where the files go, as init-batch's folder_path; null for the default. */
  folderPath: string | null;
  /** Epoch ms after which the token is refused; null when unknown. */
  tokenExpiresAt?: number | null;
}
export interface PhotosUploadExtensionOptions {
  /** iOS 27 and later: no work over cellular. Earlier versions ignore it. */
  preventsExpensiveNetworkAccess?: boolean;
}
/** `enabled` is the photo library's answer. The rest is in the ledger, which
 * native code in the app must not open (see `getExtensionProgress` in
 * src/backup/ledger.ts), so a binary may leave it null. */
export interface PhotosUploadExtensionState {
  enabled: boolean;
  lastRunAt: number | null;
  jobLimit: number | null;
  queued: number | null;
  completed24h: number | null;
}
export interface BackgroundUploadNative {
  /** Without `options` this behaves exactly as it always has; prefer
   * `stageAssets`, which leaves the argument out when there is nothing in it
   * so an older binary is never handed a parameter it does not declare. */
  stage(assets: StageRequest[], options?: StageOptions): Promise<StageOutcome>;
  enqueue(jobs: Job[], allowsCellular: boolean): Promise<void>;
  pending(): Promise<JobState[]>;
  /** Reads the finished jobs AND removes them. Kept for binaries without
   * `drainKeep`/`ack`; new callers go through `readFinishedJobs`. */
  drain(): Promise<JobResult[]>;
  /**
   * Same answer as `drain`, but the rows stay until `ack` names them, so a
   * process that dies between reading a result and writing it to the ledger
   * sees the result again on the next wake instead of losing it.
   *
   * Optional: a JS bundle can be newer than the installed native binary (an
   * OTA update over an older build). Callers check before calling.
   */
  drainKeep?(): Promise<JobResult[]>;
  /** Removes the finished rows `drainKeep` handed out, once they are recorded.
   * Optional for the same reason as `drainKeep`. */
  ack?(jobIds: string[]): Promise<void>;
  cancel(jobIds: string[]): Promise<void>;
  /** `bytes` counts small staged files only on current binaries; big ones
   * (over 50 MB) are in `bigFiles`/`bigBytes`, which older binaries omit. */
  stagingUsage(): Promise<{ bytes: number; files: number; bigFiles?: number; bigBytes?: number }>;
  removeStaged(paths: string[]): Promise<void>;
  /**
   * Deletes every staged file the caller did not name, plus any abandoned
   * `.part` export older than 24 hours. Files a persisted job still points at
   * are kept whatever `keepPaths` says.
   *
   * Optional: a JS bundle can be newer than the installed native binary (an
   * OTA update over an older build), and a missing function would throw on
   * every settle. Callers check before calling.
   */
  sweepStaging?(keepPaths: string[]): Promise<void>;
  /**
   * Inside a background relaunch, tells iOS this process is done (it has
   * settled what finished and queued the next batch) and may be suspended.
   * Until then the native side holds the relaunch open, capped at 25 seconds.
   * A no-op outside a relaunch window.
   *
   * Optional for the same reason as `sweepStaging`: an OTA bundle can run on
   * an older binary, where the native timer-free behaviour is unchanged.
   */
  finishRelaunch?(): Promise<void>;
  /** Milliseconds left in the open relaunch window, -1 when none is open.
   * Optional: absent on binaries older than this bundle. */
  relaunchWindowRemainingMs?(): Promise<number>;
  /** Epoch ms at which the open relaunch window began, 0 when none is open.
   * Gives a window an identity, so work meant to happen once per window (one
   * settle, one plan) can tell a second event in the same window from the
   * first event of the next. Optional: absent on older binaries. */
  relaunchWindowOpenedAt?(): Promise<number>;
  /**
   * Asks iOS for a window on a charger with a connection (a processing task,
   * `CHARGE_TASK_ID`, no sooner than about 15 minutes from now). Safe to call
   * again while a request is pending. False when iOS refuses the request.
   * When, or whether, the window comes is up to iOS.
   *
   * This and the window functions below are optional: absent on binaries older
   * than this bundle. Callers go through the `Safe` helpers.
   */
  scheduleChargeWindow?(): Promise<boolean>;
  /** The same for a short app-refresh window (`REFRESH_TASK_ID`, no sooner
   * than about 30 minutes from now). */
  scheduleRefresh?(): Promise<boolean>;
  /** Milliseconds left in the open charge or refresh window, -1 when none is
   * open. */
  chargeWindowRemainingMs?(): number;
  /** Ends the open charge or refresh window. A no-op when none is open. */
  chargeWindowDone?(): void;
  /**
   * Whether each asset's original is on the device, asked of the photo
   * library with network access off: nothing is ever downloaded. An id the
   * library does not know may be left out of the answer. Optional as above.
   */
  classify?(localIds: string[]): Promise<AssetLocality[]>;
  /**
   * The app group container as a plain path (no `file://`), null when this
   * build has no such group. Synchronous.
   *
   * This and the extension functions below are optional: absent on binaries
   * older than this bundle. Callers go through the `Safe` helpers.
   */
  appGroupContainerPath?(): string | null;
  /** Whether this phone can run the upload extension: iOS 26.1 or later, and
   * the extension is in the app's bundle. */
  photosUploadExtensionAvailable?(): boolean;
  /** Whether iOS can keep the extension's uploads off mobile data (iOS 27, in
   * a build that knows the option). Without it, a file handed over on Wi-Fi
   * may be sent after the phone has left it. */
  photosUploadExtensionStaysOnWifi?(): boolean;
  /** Asks for the time to run one statement on the ledger in the app group
   * container: iOS kills a process it suspends with a lock on a file there.
   * False when the process may be suspended any moment. Every true is answered
   * with one `endLedgerWork`. */
  beginLedgerWork?(): boolean;
  endLedgerWork?(): void;
  /** Turns the extension on or off with the photo library. Resolves to
   * whether it is on afterwards. Needs access to the whole library. */
  setPhotosUploadExtensionEnabled?(enabled: boolean, options?: PhotosUploadExtensionOptions): Promise<boolean>;
  /** Replaces the credentials file, atomically and readable while the phone
   * is locked (after its first unlock). */
  writeHostCredentials?(credentials: HostCredentials): Promise<void>;
  /** Removes the file; a no-op when there is none. */
  clearHostCredentials?(): Promise<void>;
  photosUploadExtensionState?(): PhotosUploadExtensionState | Promise<PhotosUploadExtensionState>;
  /** Buffered natively until the first listener: a cold background launch
   * opens the window before JS runs. */
  addListener(event: "onChargeWindow", fn: (e: ChargeWindowEvent) => void): { remove(): void };
  addListener(event: "onChargeWindowExpiring", fn: (e: ChargeWindowExpiringEvent) => void): { remove(): void };
  addListener(event: "onJobFinished", fn: (r: JobResult) => void): { remove(): void };
  addListener(event: "onProgress", fn: (p: { bytesSent: number; bytesTotal: number }) => void): { remove(): void };
}

/** Staging budget: how much of the app container the queued batch may hold.
 * A staged copy is deleted the moment its job result is acknowledged. */
export const STAGING_MAX_BYTES = 500 * 1024 * 1024;
export const STAGING_MAX_FILES = 200;
/** The video slot (AssetStager.maxBigFiles / maxBigBytes): while it is full,
 * the native side refuses videos as "busy", so planning skips them. Six
 * files, so a relaunch cycle moves more than a pair of videos; the byte cap
 * is what bounds the staging folder (it can hold this plus one export). */
export const VIDEO_SLOT_MAX_FILES = 6;
export const VIDEO_SLOT_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** The background task identifiers the native side registers at launch. Both
 * have to be in `BGTaskSchedulerPermittedIdentifiers` (app.config.ts). */
export const CHARGE_TASK_ID = "dev.dosya.backup.charge";
export const REFRESH_TASK_ID = "dev.dosya.backup.refresh";
/** How long JS has to call `chargeWindowDoneSafe` after
 * `onChargeWindowExpiring`. */
export const CHARGE_WINDOW_EXPIRY_GRACE_MS = 2_000;
/** Ids per `classify` call. */
export const CLASSIFY_BATCH_SIZE = 50;

/** The app group every target of the app shares (app.config.ts). */
export const APP_GROUP_ID = "group.dev.dosya.app";
/** Inside the app group container. */
export const HOST_CREDENTIALS_FILE = "Library/backup/hostCredentials.json";

/**
 * The native module, or null where it cannot exist: Android keeps the
 * in-process runner behind its foreground service, and Jest has no native
 * side. Every caller treats null as "use the in-process transport".
 */
export function backgroundUploadNative(): BackgroundUploadNative | null {
  if (Platform.OS !== "ios") return null;
  return requireOptionalNativeModule<BackgroundUploadNative>("DosyaBackgroundUpload");
}

/**
 * `stage` with the options left out when none are set. An older binary's
 * `stage` declares one parameter; handing it two is an argument-count error
 * on the native side, so the second only travels when it carries something.
 */
export function stageAssets(native: BackgroundUploadNative, assets: StageRequest[], options?: StageOptions): Promise<StageOutcome> {
  const opts: StageOptions = {};
  if (options?.deadlineMs !== undefined && Number.isFinite(options.deadlineMs)) opts.deadlineMs = options.deadlineMs;
  if (options?.allowNetwork !== undefined) opts.allowNetwork = options.allowNetwork;
  return Object.keys(opts).length > 0 ? native.stage(assets, opts) : native.stage(assets);
}

/**
 * The finished jobs, through `drainKeep` where the binary has it (the rows
 * stay until `ackFinishedJobs`), through the destructive `drain` otherwise.
 * `removed` tells the caller which happened: after `drain` there is nothing
 * left to acknowledge.
 */
export async function readFinishedJobs(native: BackgroundUploadNative): Promise<{ results: JobResult[]; removed: boolean }> {
  if (typeof native.drainKeep === "function") return { results: await native.drainKeep(), removed: false };
  return { results: await native.drain(), removed: true };
}

/** Removes finished rows once they are recorded. A no-op on a binary without
 * `ack`, whose `drain` already removed them. */
export async function ackFinishedJobs(native: BackgroundUploadNative, jobIds: string[]): Promise<void> {
  if (jobIds.length === 0 || typeof native.ack !== "function") return;
  await native.ack(jobIds);
}

/** When the open relaunch window began (epoch ms), 0 when none is open or the
 * binary predates the function. */
export async function relaunchWindowOpenedAtMs(native: BackgroundUploadNative): Promise<number> {
  if (typeof native.relaunchWindowOpenedAt !== "function") return 0;
  const at = await native.relaunchWindowOpenedAt();
  return Number.isFinite(at) && at > 0 ? at : 0;
}

/** Requests the charge window. False without the native function, and when
 * iOS refuses or the call fails. */
export async function scheduleChargeWindowSafe(): Promise<boolean> {
  try {
    return (await backgroundUploadNative()?.scheduleChargeWindow?.()) === true;
  } catch {
    return false;
  }
}

/** Requests the short refresh window; answers like `scheduleChargeWindowSafe`. */
export async function scheduleRefreshSafe(): Promise<boolean> {
  try {
    return (await backgroundUploadNative()?.scheduleRefresh?.()) === true;
  } catch {
    return false;
  }
}

/** Milliseconds left in the open charge or refresh window, -1 when none is
 * open or the binary predates the function. */
export function chargeWindowRemainingMsSafe(): number {
  try {
    const ms = backgroundUploadNative()?.chargeWindowRemainingMs?.();
    return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : -1;
  } catch {
    return -1;
  }
}

/** Ends the open charge or refresh window; a no-op when there is none. */
export function chargeWindowDoneSafe(): void {
  try {
    backgroundUploadNative()?.chargeWindowDone?.();
  } catch {
    // The window is already gone.
  }
}

/** Subscribes only on a binary that has the windows: an older one does not
 * declare the events. Returns the disposer. */
function listenForChargeWindows(subscribe: (native: BackgroundUploadNative) => { remove(): void }): () => void {
  try {
    const native = backgroundUploadNative();
    if (!native || typeof native.chargeWindowDone !== "function") return () => undefined;
    const sub = subscribe(native);
    return () => sub.remove();
  } catch {
    return () => undefined;
  }
}

/** A charge or refresh window iOS opened. */
export function onChargeWindow(fn: (e: ChargeWindowEvent) => void): () => void {
  return listenForChargeWindows((n) => n.addListener("onChargeWindow", fn));
}

/** iOS is taking the window back now. */
export function onChargeWindowExpiring(fn: (e: ChargeWindowExpiringEvent) => void): () => void {
  return listenForChargeWindows((n) => n.addListener("onChargeWindowExpiring", fn));
}

/**
 * Which originals are on the device. Null means "unknown" (no native
 * function, or it failed before answering anything): the caller falls back to
 * `allowNetwork: false` at staging. An asked id missing from the answer is
 * unknown too, never "not local".
 */
export async function classifyAssetsSafe(localIds: string[]): Promise<AssetLocality[] | null> {
  const native = backgroundUploadNative();
  if (!native || typeof native.classify !== "function") return null;
  const out: AssetLocality[] = [];
  for (let i = 0; i < localIds.length; i += CLASSIFY_BATCH_SIZE) {
    try {
      out.push(...await native.classify(localIds.slice(i, i + CLASSIFY_BATCH_SIZE)));
    } catch {
      return out.length > 0 ? out : null;
    }
  }
  return out;
}

/** The app group container as a plain path without a trailing slash, null
 * where there is none: Android, an older binary, a build without the group. */
export function appGroupContainerPathSafe(): string | null {
  try {
    const path = backgroundUploadNative()?.appGroupContainerPath?.();
    if (typeof path !== "string") return null;
    const clean = path.replace(/^file:\/\//, "").replace(/\/+$/, "");
    return clean.startsWith("/") ? clean : null;
  } catch {
    return null;
  }
}

/** False on Android, on older binaries and before iOS 26.1. */
export function photosUploadExtensionAvailableSafe(): boolean {
  try {
    return backgroundUploadNative()?.photosUploadExtensionAvailable?.() === true;
  } catch {
    return false;
  }
}

/** False where the binary cannot tell. */
export function photosUploadExtensionStaysOnWifiSafe(): boolean {
  try {
    return backgroundUploadNative()?.photosUploadExtensionStaysOnWifi?.() === true;
  } catch {
    return false;
  }
}

/** How often a refused statement asks again, and how often it does so before
 * it runs all the same. Timers stand still while the process is suspended, so
 * one that has asked for this long is kept awake by something else. */
export const LEDGER_WORK_RETRY_MS = 250;
export const LEDGER_WORK_MAX_ASKS = 40;

/** Runs one statement on the shared ledger while iOS cannot suspend the
 * process, and waits for such a time. Runs at once on a binary without the
 * functions, which has no shared ledger. */
export async function withLedgerAwake<T>(statement: () => Promise<T>): Promise<T> {
  const native = backgroundUploadNative();
  if (typeof native?.beginLedgerWork !== "function" || typeof native.endLedgerWork !== "function") return await statement();
  let held = native.beginLedgerWork();
  for (let asks = 1; !held && asks < LEDGER_WORK_MAX_ASKS; asks += 1) {
    await new Promise<void>((resolve) => { setTimeout(resolve, LEDGER_WORK_RETRY_MS); });
    held = native.beginLedgerWork();
  }
  try {
    return await statement();
  } finally {
    if (held) native.endLedgerWork();
  }
}

/** Turns the extension on or off; answers whether it is on afterwards, and
 * null when that is not known (no native function, or the call failed). */
export async function setPhotosUploadExtensionEnabledSafe(enabled: boolean, options?: PhotosUploadExtensionOptions): Promise<boolean | null> {
  try {
    const native = backgroundUploadNative();
    if (typeof native?.setPhotosUploadExtensionEnabled !== "function") return null;
    const on = options?.preventsExpensiveNetworkAccess === undefined
      ? await native.setPhotosUploadExtensionEnabled(enabled)
      : await native.setPhotosUploadExtensionEnabled(enabled, { preventsExpensiveNetworkAccess: options.preventsExpensiveNetworkAccess });
    return on === true;
  } catch {
    return null;
  }
}

/** False when the file was not written: the extension must stay off then. */
export async function writeHostCredentialsSafe(credentials: HostCredentials): Promise<boolean> {
  try {
    const native = backgroundUploadNative();
    if (typeof native?.writeHostCredentials !== "function") return false;
    await native.writeHostCredentials(credentials);
    return true;
  } catch {
    return false;
  }
}

/** False when the file may still be there. True where it cannot exist. */
export async function clearHostCredentialsSafe(): Promise<boolean> {
  try {
    await backgroundUploadNative()?.clearHostCredentials?.();
    return true;
  } catch {
    return false;
  }
}

/** Null when the binary does not know or the call failed. */
export async function photosUploadExtensionStateSafe(): Promise<PhotosUploadExtensionState | null> {
  try {
    const s = await backgroundUploadNative()?.photosUploadExtensionState?.();
    if (!s) return null;
    return {
      enabled: s.enabled === true,
      lastRunAt: s.lastRunAt ?? null,
      jobLimit: s.jobLimit ?? null,
      queued: s.queued ?? null,
      completed24h: s.completed24h ?? null,
    };
  } catch {
    return null;
  }
}
