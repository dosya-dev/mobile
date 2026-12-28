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
