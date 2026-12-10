import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

export type StageRequest = { localId: string; kind: "original" | "pairedVideo" };
export type StagedFile = { localId: string; kind: "original" | "pairedVideo"; path: string; size: number; filename: string; mime: string };
export type StageFailure = { localId: string; kind: "original" | "pairedVideo"; reason: "unreadable" | "empty" | "nospace" | "budget" | "busy" };
export type Job = { jobId: string; path: string; url: string; headers: Record<string, string> };
export type JobState = { jobId: string; state: "queued" | "running" | "done" | "failed"; bytesSent: number; bytesTotal: number; httpStatus?: number; etag?: string; error?: string };
export type JobResult = { jobId: string; ok: boolean; httpStatus?: number; etag?: string; error?: string };
export interface BackgroundUploadNative {
  stage(assets: StageRequest[]): Promise<{ staged: StagedFile[]; failed: StageFailure[] }>;
  enqueue(jobs: Job[], allowsCellular: boolean): Promise<void>;
  pending(): Promise<JobState[]>;
  drain(): Promise<JobResult[]>;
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
  addListener(event: "onJobFinished", fn: (r: JobResult) => void): { remove(): void };
  addListener(event: "onProgress", fn: (p: { bytesSent: number; bytesTotal: number }) => void): { remove(): void };
}

/** Staging budget: how much of the app container the queued batch may hold.
 * A staged copy is deleted the moment its job result is acknowledged. */
export const STAGING_MAX_BYTES = 500 * 1024 * 1024;
export const STAGING_MAX_FILES = 200;
/** The video slot (AssetStager.maxBigFiles / maxBigBytes): while it is full,
 * the native side refuses videos as "busy", so planning skips them. */
export const VIDEO_SLOT_MAX_FILES = 2;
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
