import {
  openLedger, upsertAsset, getAsset, getAssetsBulk, setStatus, setMpSession, markPairChecked, seedAssets, healPlatformErrors,
  bumpAttempts, listOwed, listOwedIds, listStartedUploads, forgetStartedUpload, holdStartedUpload, listUploadedUnpaired, oldestOwedCreatedAt, requeueToPending, retireExhausted, listUnclassified, setClassified,
  getScanProgress, setScanProgress, clearScanProgress, type LedgerRow,
} from "./ledger";
import { backgroundTransportAvailable, queueNextBatch, settleFinishedJobs, cancelQueuedJobs, releaseStagedLarge, queuedJobCount } from "./transport/backgroundTransport";
import { backgroundUploadNative, classifyAssetsSafe, CLASSIFY_BATCH_SIZE } from "../../modules/dosya-background-upload";
import { isWorkerConfigSupported } from "../../modules/dosya-backup-service";
import { albumOfAsset, scanAssets, resolveAsset, type ResolvedAsset, type ScannedAsset } from "./scanner";
import { assetPasses } from "./filters";
import { getWatermark, advanceWatermark, WATERMARK_OVERLAP_S, FULL_RECONCILE_AFTER_S } from "./watermark";
import { computeFingerprint } from "./fingerprint";
import { checkFingerprints, recordFingerprint } from "./api";
import { BATCH_MAX, completeDirect } from "./directApi";
import { queueDeleteAfterBackup, flushDeleteAfterBackup, clearDeleteQueue } from "./cleanup";
import { startBackupServiceSoon, updateBackupService, stopBackupService } from "./foregroundService";
import { useBackupSettings, getHealedVersion, setHealedVersion } from "./settings";
import { classifyOutcome, DEFAULT_BUSY_HOLD_MS, HEAL_UNREADABLE_ROWS, PLATFORM_ERROR_PATTERNS, PLATFORM_ERROR_I18N, UNREADABLE_I18N_KEY } from "./transport/outcomes";
import { ensureAlbumDefaults } from "./albumDefaults";
import { mimeForFilename } from "./mime";
import { resolvePairedVideo, livePhotoLedgerId, discardLivePhotoTemp } from "./livePhoto";
import { appLeaseUntil, claimForApp, heldElsewhere, leaseKeeper, releaseForApp } from "./leases";
import { UploadWindowClosedError, watchRemoval } from "@/upload/cancel";
import { uploadResumable, type ResumableSession } from "@/upload/resumable";
import { forgetFolderIfGone, resolveBackupFolder } from "./folders";
import { ensureBackupCompletionSubscribed, registerBackupUpload, backupLocalIdsInStore, purgeBackupUploadRegistry, releaseBackupUploads, settleRunIfDrained, whenCompletionsRecorded } from "./completion";
import { useBackupRun } from "./runState";
import { recordBackupRun } from "./history";
import { AppState, Platform } from "react-native";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadStore } from "@/upload/store";
import { startUploads, isFatalUploadError, drainPump, setBackupPumpDeadline, isBackupPumpPastDeadline } from "@/upload/controller";
import { useUploadBlock } from "@/upload/uploadBlock";
import { ApiError } from "@/api";
import { t } from "@/lib/i18n";
import { makeT } from "@/i18n/translator";
import type { MessageKey } from "@/i18n/keys";
import en from "@/i18n/messages/en.json";
import { getDisplayVersion } from "@/lib/appVersion";
import { getBackupHold, resetManualRunOverride } from "@/upload/pacing";
import type { UploadItem } from "@/upload/types";
import { localDigits } from "@/lib/format-locale";
import { startPosterOnUpload } from "@/files/posterOnUpload";

export const MAX_SINGLE_SHOT = 50 * 1024 * 1024;
export const MAX_BACKUP_ATTEMPTS = 5;

/**
 * Product switch: how many LOCAL files a background window may still stage
 * while a battery or thermal hold is in force (the originals are on the
 * phone, so no download; the uploads themselves wait for the system's
 * discretionary scheduling, which runs them once the phone charges). Real,
 * bounded work that keeps the relaunch chain armed through a night that
 * starts at 19 %. 0 turns it off: a held window then settles and plans
 * nothing.
 */
export const BATTERY_HOLD_LOCAL_FILES = 5;

// Stills backed up before Live Photo pairing existed have no paired-video row.
// Each run probes at most this many of them (a native call per still, and an
// extraction + upload for the ones that turn out to be Live Photos), so a big
// library is caught up over a series of runs instead of one very long one.
let LIVE_PHOTO_BACKFILL_PER_RUN = 25;

// Test hook.
export function __setLivePhotoBackfillLimit(n: number): void {
  LIVE_PHOTO_BACKFILL_PER_RUN = n;
}

/** How long one worker window on Android goes through photos the worker sent
 * without looking for the video in them (see backfillPairs). */
const PAIR_BACKFILL_MS = 2 * 60_000;

/** How many unfinished rows an incremental in-process run takes from the
 * ledger, and how many at a time go through the pipeline. */
const OWED_ROWS_PER_RUN = 1_000;
const OWED_BATCH = 50;
/** A full reconcile saves its place every this many assets. */
const SCAN_PROGRESS_EVERY = 500;
/** One started longer ago than this begins again from the newest photo: what
 * was added behind its place since has waited long enough. */
const SCAN_RESUME_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
/** Originals a window may ask the photo library to locate, and the share of
 * its staging time (up to a ceiling) that asking may take. */
const CLASSIFY_PER_WINDOW = 200;
const CLASSIFY_TIME_SHARE = 0.2;
const CLASSIFY_MAX_MS = 10_000;
/** The ending of a Live Photo motion half's ledger id (see livePhotoLedgerId). */
const PAIRED_VIDEO_SUFFIX = livePhotoLedgerId("");

// Backpressure: how many backup uploads may be live (queued + uploading) in
// the store at once. The scan WAITS at this ceiling before materializing and
// enqueueing more - so a 5,000-photo library never sits in memory as 5,000
// queue items, and iCloud originals download paced to upload speed instead
// of all up-front. Bounded queue = bounded RAM, disk churn, and heat.
let MAX_LIVE_QUEUE = 120;

// Test hook: shrink the ceiling so specs don't need hundreds of items.
export function __setMaxLiveQueue(n: number): void {
  MAX_LIVE_QUEUE = n;
}

// How long a run will sit waiting for Wi-Fi or a charger before it gives up and
// ends cleanly. Without a deadline, going offline or unplugging mid-run parked
// runBackup forever: on Android the foreground service stayed up, and a headless
// background run hung until the OS killed it. Ending the run costs nothing - the
// watermark is not advanced and the ledger rows stay pending, so the next run
// (hourly task, media event, or the user) picks up exactly where this stopped.
const DEFAULT_HOLD_DEADLINE_MS = 5 * 60_000;
let HOLD_DEADLINE_MS = DEFAULT_HOLD_DEADLINE_MS;

// Test hook: shrink (or, with null, restore) the hold deadline.
export function __setHoldDeadline(ms: number | null): void {
  HOLD_DEADLINE_MS = ms ?? DEFAULT_HOLD_DEADLINE_MS;
}

// Set when a hold outlasted the deadline. Read like `cancelRequested`: the scan
// and the large-file loop stop, and the watermark is left where it was.
let holdTimedOut = false;

// Set when the caller's window closed under the run (the Android worker's
// budget, an iOS slot). Read like `holdTimedOut`: the scan and the large-file
// loop stop, the pump starts nothing new, and the watermark stays put so the
// rows this run never reached are seen again by the next incremental scan.
let deadlinePassed = false;

// Bumped by every Stop and every deadline cut, so a watermark advance that
// was waiting on the pump can tell that the queue it was waiting for was
// emptied by hand rather than drained.
let cutGeneration = 0;

// Set when the server answered `surface_disabled` - the mobile platform switch
// is off. Read like `holdTimedOut`: the scan and the large-file loop stop and
// the watermark stays put, so nothing is skipped. Deliberately NOT the upload
// block: that store is persisted, keeps the background task from even trying
// until someone taps retry by hand, and raises a "Backup paused" notification.
// Maintenance is the platform's state, not the user's, and the next scheduled
// run is supposed to pick straight back up once it is over - so this flag lives
// only for the duration of the run.
let haltedForMaintenance = false;

function unsettledBkCount(): number {
  return useUploadStore.getState().items.filter(
    (i) => i.id.startsWith("bk_") && (i.status === "queued" || i.status === "uploading"),
  ).length;
}

// Also parks the scan while a policy hold is in force (Wi-Fi dropped, charger
// unplugged): materializing here downloads iCloud originals, and doing that
// over mobile data is exactly what Wi-Fi-only exists to prevent. A manual Stop
// or a fatal block still ends the wait, and so does the caller's deadline: a
// bounded window must hand back a process with nothing half-done in it.
async function waitForQueueRoom(deadlineAt: () => number = () => Number.POSITIVE_INFINITY): Promise<void> {
  let heldSince: number | null = null;
  while (!cancelRequested && !holdTimedOut && !haltedForMaintenance && !useUploadBlock.getState().reason) {
    if (Date.now() >= deadlineAt()) {
      deadlinePassed = true;
      return;
    }
    const hold = getBackupHold();
    const crowded = unsettledBkCount() >= MAX_LIVE_QUEUE;
    if (!hold && !crowded) return;
    if (hold) {
      const now = Date.now();
      heldSince ??= now;
      if (now - heldSince >= HOLD_DEADLINE_MS) {
        // The network or the charger is not coming back on this run's watch.
        holdTimedOut = true;
        return;
      }
    } else {
      // Backpressure alone never ends a run - the queue IS draining.
      heldSince = null;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

export interface BackupSummary {
  scanned: number; enqueued: number; deduped: number; largeUploaded: number; largeFailed: number; unreadable: number; skippedLarge: number;
  /** True when nothing ran because another run was in flight. Every count is
   * zero then, which a real run that found nothing also reports - so this is
   * how a caller tells "nothing to do" from "did not look". */
  skipped?: boolean;
  /** Items the run tried to read from the library in order to send them. */
  planned?: number;
  /** Time spent reading (exporting) them, in ms. */
  stagingMs?: number;
}

/** How the process was woken, when a bounded window is behind the run. */
export type RunWindow = "relaunch" | "processing" | "worker" | "launch" | "charge";

/** A live reading of the deadline, so a plan resumed in a later window sees
 * that window's deadline rather than the one it was frozen with. `hardEndMs`
 * is when the window closes for good, when the caller knows it; `signal`
 * fires when it closes before that. */
export interface DeadlineRef { readonly deadlineMs: number; readonly hardEndMs?: number; readonly signal?: AbortSignal }

/** A policy hold the caller decided to run through rather than skip: inside
 * a window the settle still has to happen, and `wifi` plans for later over
 * Wi-Fi while `power` plans a bounded batch of local files. */
export type PolicyHold = "wifi" | "power";

export interface RunOptions {
  /** Automatic trigger (background task / media listener): scan incrementally
   * from the watermark; a full reconcile runs when the last one is stale.
   * Manual runs always sweep the whole library. */
  auto?: boolean;
  /** iOS media-change events name exactly what was inserted - process just
   * those assets, no scanning at all. */
  targetedAssets?: ScannedAsset[];
  /** Wall-clock budget for staging; background callers pass theirs. */
  deadlineMs?: number;
  /** The same budget, read live. Wins over `deadlineMs` when both are given. */
  deadline?: DeadlineRef;
  /** The kind of window the run is inside, when it is inside one. */
  window?: RunWindow;
  /** The caller already settled the finished jobs in this window; do not
   * settle again before planning. */
  settled?: boolean;
  /** The policy hold in force when the caller decided to run anyway. */
  hold?: PolicyHold;
  /** "in-process": upload from this process even where the system's
   * background transport could take the files. For the overnight session and
   * the charge window, where the process stays alive to do it. */
  engine?: "in-process";
}

/** Where a full reconcile is: photos captured at or before `before` are still
 * to be looked at, in `album` when albums are walked one by one. */
interface ScanPlace { album: string | null; before: number }

function parseScanPlace(cursor: string | null | undefined): ScanPlace | null {
  if (!cursor) return null;
  try {
    const p = JSON.parse(cursor) as Partial<ScanPlace>;
    return typeof p.before === "number" ? { album: typeof p.album === "string" ? p.album : null, before: p.before } : null;
  } catch {
    return null;
  }
}

/** The window whose originals are being located, by its end, and how many
 * have been asked about in it. */
let classifiedIn = { window: 0, count: 0 };

/**
 * Asks the photo library which of the next originals are on the phone, so the
 * planner does not spend a short window finding out by exporting. Bounded in
 * number and time. No answer changes nothing: staging refuses a download by
 * itself where there is no time for one.
 */
async function classifyBeforePlanning(workspaceId: string, deadlineMs: number, windowEndMs: number): Promise<void> {
  if (classifiedIn.window !== windowEndMs) classifiedIn = { window: windowEndMs, count: 0 };
  const w = classifiedIn;
  const stopAt = Date.now() + Math.min(CLASSIFY_MAX_MS, (deadlineMs - Date.now()) * CLASSIFY_TIME_SHARE);
  if (w.count >= CLASSIFY_PER_WINDOW || Date.now() >= stopAt) return;
  const work = (async () => {
    const ids = await listUnclassified(workspaceId, CLASSIFY_PER_WINDOW - w.count, MAX_BACKUP_ATTEMPTS);
    for (let i = 0; i < ids.length && Date.now() < stopAt; i += CLASSIFY_BATCH_SIZE) {
      const chunk = ids.slice(i, i + CLASSIFY_BATCH_SIZE);
      w.count += chunk.length;
      const found = await classifyAssetsSafe(chunk);
      if (!found) return;
      await setClassified(workspaceId, found);
    }
  })().catch(() => {});
  // An answer that comes late is still recorded; the plan does not wait for it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((r) => { timer = setTimeout(r, Math.max(0, stopAt - Date.now())); })]);
  clearTimeout(timer);
}

let uploadSeq = 0;

let cancelRequested = false;

// Latched by a manual Stop: auto triggers (media-change listener, hourly
// background task) must NOT restart the engine the user just stopped - the
// run's own library events (iCloud downloads, delete-after-backup) would
// otherwise re-trigger it ~2s after the tap. Cleared by the next manual
// start; resets naturally on app relaunch. The autoBackup SETTING is
// untouched - this is a session-scoped "the user said stop".
let manualStopLatch = false;

export function isManuallyStopped(): boolean {
  return manualStopLatch;
}

export function clearManualStop(): void {
  manualStopLatch = false;
}

/**
 * Stop an in-progress backup NOW: drop all not-done backup uploads (queued AND
 * in-flight) so the run goes idle immediately, and set the cancel flag so the
 * scan / large-file loops bail out. Dropping an item also ends its transfer
 * (see upload/cancel.ts). The ledger row stays "pending" and is re-checked +
 * server-deduped by the next runBackup ("Continue"), which goes on with a large
 * file from the parts that are up. Trade-off: a file whose last byte had just
 * arrived is stored all the same, and could re-upload once.
 */
export function stopBackup(): void {
  manualStopLatch = true;
  cancelRequested = true;
  cutGeneration += 1;
  // Drop anything queued for delete-after-backup. The user stopped the run;
  // deleting originals it had already uploaded would be a nasty surprise, and
  // leaving them queued would let the NEXT run's flush delete them.
  clearDeleteQueue();
  // Jobs already handed to iOS keep running after the app is suspended, so
  // dropping the store items is not enough on the background transport: the
  // queued ones have to be cancelled natively too.
  // The run state only names a workspace once a run has started IN THIS
  // PROCESS. After a relaunch (the jobs outlived the app) Stop is the first
  // thing this process does, so fall back to the workspace the user is on -
  // otherwise the cancel is skipped and iOS keeps uploading.
  const ws = useBackupRun.getState().workspaceId ?? useWorkspaceStore.getState().activeId;
  // Fire and forget: stopBackup is synchronous, and a cancel that fails must
  // not surface as an unhandled rejection - the next run re-plans the rows.
  if (ws && backgroundTransportAvailable(ws)) void cancelQueuedJobs(ws).catch(() => {});
  // The user asked for idle: show it now rather than after the cancel round
  // trip. A job iOS was mid-way through still finishes, and its onJobFinished
  // event re-reads the real count.
  useBackupRun.getState().setBackgroundJobs(0);
  // Take the notification down with the run, or it outlives the engine.
  stopBackupService();
  const dropped: string[] = [];
  useUploadStore.setState((s) => ({
    items: s.items.filter((i) => {
      const live = i.id.startsWith("bk_") && (i.status === "queued" || i.status === "uploading");
      if (live) dropped.push(i.id);
      return !live;
    }),
  }));
  releaseBackupUploads(dropped);
  // Those items are gone from the store, so the completion subscription will
  // never see a last settle - the usual moment a manual run's "over mobile data
  // this time" permission lapses. Hand it back here instead, or Wi-Fi-only
  // stays unenforced for the rest of the process.
  resetManualRunOverride();
  useBackupRun.getState().idle();
}

// True only while runBackup's own body is executing. The manual path backs up
// to each destination SEQUENTIALLY (await per workspace), so this never blocks
// the next destination - it only blocks a run starting on top of a live one.
let runInFlight = false;

/**
 * Nothing about the engine is reentrant: `cancelRequested`, the watermark and
 * the upload registry are module state shared by every caller. A second run
 * starting mid-backup also called startScan() and, finding nothing new to
 * enqueue, ended with idle() - which tore down the FIRST run's Android
 * dataSync foreground service. The media-change listener fires on every
 * library change, so a user taking photos during their own backup cycled the
 * service (and the upload's protection against the screen locking) every few
 * seconds.
 */
export async function runBackup(workspaceId: string, workspaceName?: string, opts: RunOptions = {}): Promise<BackupSummary> {
  if (runInFlight) return { scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0, skipped: true };
  runInFlight = true;
  // Backed-up videos get their poster from the file on this phone. Installed
  // here as well as at launch: a background run is headless (no _layout).
  startPosterOnUpload();
  try {
    return await runBackupBody(workspaceId, workspaceName, opts);
  } catch (e) {
    // A thrown scan used to leave "Backing up" on the screen and the Android
    // service (and its notification) up until the next run took them down.
    // The run is over; say so, then let the caller see the failure.
    useBackupRun.getState().idle();
    stopBackupService();
    throw e;
  } finally {
    runInFlight = false;
    const waiters = runIdleWaiters;
    runIdleWaiters = [];
    for (const w of waiters) w();
  }
}

let runIdleWaiters: Array<() => void> = [];

/**
 * Resolves once no run is in flight - at once if none is. A background
 * relaunch window is released only then: runs started by the foreground
 * triggers, the Backup tab or onboarding are not tracked by background.ts,
 * and a process suspended mid-run resumes that run when iOS wakes it.
 */
export function whenRunIdle(): Promise<void> {
  if (!runInFlight) return Promise.resolve();
  return new Promise((resolve) => { runIdleWaiters.push(resolve); });
}

/**
 * Takes every backup item the pump has not started out of the upload store.
 * Called when a bounded window closes: the items' ledger rows are `pending`
 * and uncharged (nothing was tried), so the next run plans them again, and
 * the process can be torn down with nothing half-done. Items mid-upload are
 * left to finish. Returns how many were removed: none while no deadline is
 * in force, because a run the user started since has lifted it and the queue
 * is that run's now.
 */
export function dropUnstartedBackupItems(): number {
  if (!isBackupPumpPastDeadline()) return 0;
  const dropped: string[] = [];
  useUploadStore.setState((s) => ({
    items: s.items.filter((i) => {
      if (i.id.startsWith("bk_") && i.status === "queued") { dropped.push(i.id); return false; }
      return true;
    }),
  }));
  if (dropped.length === 0) return 0;
  purgeBackupUploadRegistry(dropped);
  // The queue did not drain; it was emptied. A watermark advance waiting on
  // it must not read this as "everything planned from the scan is up".
  cutGeneration += 1;
  return dropped.length;
}

/** English rendering of the engine's own wordings, for rows written under
 * another UI language before the current one. */
const tEnglish = makeT("en", en, en);

/** The version the ledger was last healed for, in this process. */
let healedVersion: string | null = null;

/**
 * Once per app version, on the first unbounded run: rows that platform
 * failures retired (an expired link, a relaunch that lost its task, a sweep,
 * a timeout) go back to `pending` with their attempts cleared. Matched on a
 * bounded set of wordings - the native and server English plus the engine's
 * own keys in the current language and in English - never a blanket reset.
 * Best effort: a heal that fails runs again on the next unbounded run.
 */
async function healRetiredRowsOnce(): Promise<void> {
  const version = getDisplayVersion() ?? "dev";
  if (healedVersion === version) return;
  try {
    if ((await getHealedVersion()) === version) { healedVersion = version; return; }
    const wordings = HEAL_UNREADABLE_ROWS ? [...PLATFORM_ERROR_I18N, { key: UNREADABLE_I18N_KEY }] : PLATFORM_ERROR_I18N;
    const ours = wordings.flatMap(({ key, values }) => [t(key as MessageKey, values), tEnglish(key as MessageKey, values)]);
    await healPlatformErrors([...PLATFORM_ERROR_PATTERNS, ...ours]);
    await setHealedVersion(version);
    healedVersion = version;
  } catch {
    // The rows stay retired until the next unbounded run tries again.
  }
}

/** Test hook: forget which version was healed in this process. */
export function __resetHealedVersion(): void {
  healedVersion = null;
}

/**
 * What a window may plan under a hold. Wi-Fi-only off Wi-Fi: plan as usual,
 * but the jobs wait for Wi-Fi (the system's transport does that by itself) and
 * nothing is downloaded. Charger, battery or heat: a bounded batch of local
 * files, or nothing when the switch is off. Offline: nothing - planning needs
 * the API.
 */
function planLimitsForHold(hold: PolicyHold | "offline"): { allowNetwork: boolean; allowsCellular?: boolean; maxFiles?: number } | null {
  if (hold === "offline") return null;
  if (hold === "wifi") return { allowNetwork: false, allowsCellular: false };
  if (BATTERY_HOLD_LOCAL_FILES <= 0) return null;
  return { allowNetwork: false, maxFiles: BATTERY_HOLD_LOCAL_FILES };
}

/** The live hold, in the terms planLimitsForHold reads. */
function liveHold(): PolicyHold | "offline" | null {
  const hold = getBackupHold();
  if (!hold) return null;
  if (hold === "offline") return "offline";
  if (hold === "waiting for Wi-Fi") return "wifi";
  return "power";
}

async function runBackupBody(workspaceId: string, workspaceName?: string, opts: RunOptions = {}): Promise<BackupSummary> {
  cancelRequested = false;
  holdTimedOut = false;
  haltedForMaintenance = false;
  deadlinePassed = false;
  // The caller's window, read live: a plan frozen in one window and resumed
  // in the next must see the new deadline, not the one it fell asleep with.
  const deadlineAt = (): number => opts.deadline?.deadlineMs ?? opts.deadlineMs ?? Number.POSITIVE_INFINITY;
  const bounded = Number.isFinite(deadlineAt());
  // The in-process pump starts no backup item past the window; an unbounded
  // run lifts a deadline an earlier bounded run left behind.
  setBackupPumpDeadline(bounded ? deadlineAt() : null);
  const cutShort = (): boolean => cancelRequested || holdTimedOut || haltedForMaintenance || deadlinePassed || !!useUploadBlock.getState().reason;
  // Drop backup items settled in a previous run: their bytes would otherwise
  // inflate this run's speed/ETA math (fresh batch clock, old uploadedBytes)
  // and stale error rows would pile up under the new run's live feed.
  const droppedIds: string[] = [];
  useUploadStore.setState((s) => ({
    items: s.items.filter((i) => {
      const settled = i.id.startsWith("bk_") && (i.status === "done" || i.status === "error");
      if (settled) droppedIds.push(i.id);
      return !settled;
    }),
  }));
  purgeBackupUploadRegistry(droppedIds); // their completion bookkeeping is orphaned too
  useUploadStore.getState().resetSettledBk(); // new run: folded baselines restart
  await openLedger();
  // The first unbounded run after an update gives the rows that platform
  // failures retired another go. Not in a window: the heal is one UPDATE,
  // but the window's seconds are for planning.
  if (!bounded) await healRetiredRowsOnce();
  // Camera bucket ids need media permission and an album query, so platform
  // defaults cannot be resolved at hydrate time - they land here, once ever.
  await ensureAlbumDefaults();
  const filters = useBackupSettings.getState().settings.filters;
  // Android only: keeps the run alive once the screen locks. No-op elsewhere.
  // Not at once: a check that finds nothing is over before it would show.
  startBackupServiceSoon(t("backup.label.lookingForNewPhotos"));
  useBackupRun.getState().startScan(workspaceName ?? null, workspaceId);
  ensureBackupCompletionSubscribed();
  // iOS with the background transport on: uploads are handed to the OS, which
  // runs them after the app is suspended. The scan only seeds ledger rows and
  // the transport plans from there.
  const transport = backgroundTransportAvailable(workspaceId);
  const background = transport && opts.engine !== "in-process";
  // Android's worker sends what is in the ledger by itself, and only that: it
  // is this engine that finds the library for it, and picks up what it left.
  const worker = Platform.OS === "android" && !background && isWorkerConfigSupported();
  const workerWindow = worker && opts.window === "worker" && !!opts.auto && !opts.targetedAssets;
  if (transport && !opts.settled) {
    // Results first: a relaunch's finished uploads become ledger rows before
    // the planner looks at what is still pending. Not when the wake that
    // started this run has already done it: one settle per window.
    await settleFinishedJobs().catch(() => {});
  }
  const summary: BackupSummary = { scanned: 0, enqueued: 0, deduped: 0, largeUploaded: 0, largeFailed: 0, unreadable: 0, skippedLarge: 0 };
  // `mime` is set only for a transport-staged file, where the native side
  // typed the export itself; the in-process path derives it from the filename.
  const pendingLarge: { asset: ResolvedAsset; fp: string | null; mime?: string }[] = [];
  // Staged copies the transport handed back in `large`: this run owns them and
  // deletes each one the moment it is done with it (uploaded, failed, or never
  // reached). The library asset itself is untouched, so the ledger row's next
  // run simply stages it again.
  const stagedLargeUris = new Set<string>();
  const nowS = Math.floor(Date.now() / 1000);
  const watermark = opts.auto && !opts.targetedAssets ? await getWatermark(workspaceId) : null;
  // A full reconcile walks the whole library; a bounded window has seconds,
  // and spends them planning. The daily reconcile waits for an unbounded run
  // (the launch pass, the app open). A worker window has minutes, and with
  // the app closed for days it is the only place such a look can happen: there
  // it only fills the ledger, and goes on in the next window where it stopped.
  const fullScan =
    !opts.targetedAssets &&
    (!opts.auto || ((!bounded || workerWindow) && (!watermark || nowS - watermark.lastFullScanAt >= FULL_RECONCILE_AFTER_S)));
  /** The look through the library puts rows into the ledger and sends nothing. */
  const seedsOnly = background || (workerWindow && fullScan);
  /** That look is under way: what onBatch gets is from the library, not from the ledger. */
  let seeding = false;
  let newestSeen = 0;
  let livePhotoProbes = 0;
  let planned = 0;
  let stagingMs = 0;
  /** The in-process engine's "staging": the library hands over the file. */
  const readAsset = async (a: ScannedAsset): ReturnType<typeof resolveAsset> => {
    const from = Date.now();
    try { return await resolveAsset(a); } finally { planned += 1; stagingMs += Date.now() - from; }
  };
  /** Takes rows for this run, so the photo library's extension does not send
   * them as well. Answers with the ones it may have. */
  const claim = (ids: string[]): Promise<Set<string>> =>
    claimForApp(workspaceId, ids, appLeaseUntil(bounded ? opts.deadline?.hardEndMs ?? deadlineAt() : undefined));
  /** Assets this run took from the ledger, so the scan does not take them again. */
  const fromLedger = new Set<string>();
  /** Files whose upload the server is still to register: nobody sends them. */
  const unregistered = new Set<string>();

  /**
   * Ask whether a still is a Live Photo and, if so, stage its paired video as
   * a sibling upload under its own ledger row. Marks the still checked either
   * way so it is not asked again. `folderId` is passed when the caller has
   * already resolved it for the still.
   */
  const stageLivePhotoPair = async (a: ScannedAsset & { uri?: string }, folderId?: string | null): Promise<UploadItem | null> => {
    const paired = await resolvePairedVideo({ id: a.id, uri: a.uri, filename: a.filename });
    await markPairChecked(workspaceId, a.id);
    if (!paired) return null;
    const pairedId = livePhotoLedgerId(a.id);
    await upsertAsset({
      workspace_id: workspaceId, local_id: pairedId, filename: paired.name,
      size: paired.size, created_at: a.createdAt,
    });
    const folder = folderId === undefined ? await resolveBackupFolder(workspaceId, a.createdAt) : folderId;
    uploadSeq += 1;
    const pairedUploadId = `bk_${pairedId}_${uploadSeq}`;
    registerBackupUpload(pairedUploadId, workspaceId, pairedId);
    return {
      id: pairedUploadId,
      name: paired.name,
      uri: paired.uri,
      size: paired.size,
      mime: paired.name.endsWith(".MP4") ? "video/mp4" : "video/quicktime",
      folderId: folder,
      workspaceId,
      status: "queued",
      progress: 0,
      // The paired video shares the photo's moment - the library has no
      // separate dates for it.
      sourceCreatedAt: a.createdAt,
      sourceModifiedAt: a.modifiedAt,
    };
  };

  /**
   * Whether an already-uploaded still still owes us a Live Photo probe: never
   * asked, or asked and the pair's own upload failed and can retry.
   */
  const owesPairProbe = (a: ScannedAsset, row: LedgerRow, rowsById: Map<string, LedgerRow>, active: Set<string>): boolean => {
    if (a.mediaType !== "photo") return false;
    const pairedId = livePhotoLedgerId(a.id);
    if (active.has(pairedId)) return false;
    const pair = rowsById.get(pairedId);
    if (pair && heldElsewhere(pair)) return false;
    // `pending` with nothing in flight: opened by a run whose window closed.
    if (pair) return (pair.status === "error" || pair.status === "pending") && (pair.attempts ?? 0) < MAX_BACKUP_ATTEMPTS;
    return !row.pair_checked;
  };

  /**
   * The last look before items go to the pump: takes their rows, again for
   * those held since they were read (the wait for the pump starts now), and
   * leaves out what the extension has got to meanwhile.
   */
  const claimItems = async (entries: { item: UploadItem; localId: string }[]): Promise<{ item: UploadItem; localId: string }[]> => {
    const mine = await claim(entries.map((e) => e.localId));
    const gone = entries.filter((e) => !mine.has(e.localId));
    if (gone.length === 0) return entries;
    purgeBackupUploadRegistry(gone.map((e) => e.item.id));
    for (const e of gone) if (e.localId.endsWith(PAIRED_VIDEO_SUFFIX)) await discardLivePhotoTemp(e.item.uri);
    return entries.filter((e) => mine.has(e.localId));
  };

  const onBatch = async (assets: ScannedAsset[], owed = false) => {
    const batch = assets.filter((a) => !unregistered.has(a.id) && (owed || !fromLedger.has(a.id)));
    // Stop dead on cancel OR on a fatal workspace error (storage limit etc.)
    // raised by an earlier batch's uploads - scanning, resolving (iCloud
    // downloads!), fingerprinting, and enqueueing more files is pointless
    // and would just re-fail every batch. The window closing stops it too.
    if (Date.now() >= deadlineAt()) deadlinePassed = true;
    if (cutShort()) return;
    if (background || seeding) {
      // The background transport, and Android's worker, plan from the ledger,
      // so a scan only has to make sure every eligible asset has a row. No materialising here: that
      // is the staging step, budgeted separately.
      for (const a of batch) { summary.scanned += 1; newestSeen = Math.max(newestSeen, a.createdAt); }
      await seedAssets(workspaceId, batch.map((a) => ({ local_id: a.id, filename: a.filename, created_at: a.createdAt })));
      return;
    }
    // Backpressure: don't process (materialize/fingerprint/enqueue) this batch
    // until the live queue has drained below the ceiling.
    await waitForQueueRoom(deadlineAt);
    if (cutShort()) return;
    // Everything below makes API calls (checkFingerprints, resolveBackupFolder)
    // that can 503 with surface_disabled the moment the mobile platform switch
    // goes off - the very first one a real run makes. Wrapped so that halts
    // the run the same way a workspace-fatal error does (see the catch below)
    // instead of rejecting runBackup() outright, which callers were reporting
    // as "Backup failed" and which left the background task retrying every
    // ~15 minutes against a paused surface.
    /** Rows taken here that nothing has been handed to yet. */
    const idle = new Set<string>();
    try {
      // Assets that already have a live (queued/uploading/done) item in the
      // upload store - e.g. a second runBackup overlapping an in-flight one
      // (double-tap "Back up now", or a background run overlapping a
      // foreground one). Skip them so they don't get double-enqueued into a
      // second upload of the same file. Read once per batch since the store
      // changes as uploads settle; an errored/settled asset is NOT in this
      // set, so it can still retry on a later run.
      const activeLocalIds = backupLocalIdsInStore();
      // One IN-query per batch instead of a point read per asset (see getAssetsBulk).
      // A photo's paired-video key rides along so the Live Photo checks below
      // are answered from this map rather than a point read per photo.
      const rowsById = await getAssetsBulk(
        workspaceId,
        batch.flatMap((a) => (a.mediaType === "photo" ? [a.id, livePhotoLedgerId(a.id)] : [a.id])),
      );

      const free = await claim(batch.filter((a) => rowsById.get(a.id)?.status === "pending" && !activeLocalIds.has(a.id)).map((a) => a.id));
      for (const id of free) idle.add(id);

      // 1. Reconcile into the ledger; keep only not-yet-uploaded, not-in-flight assets.
      const fresh: ResolvedAsset[] = [];
      const pairBackfill: ScannedAsset[] = [];
      for (const a of batch) {
        summary.scanned += 1;
        newestSeen = Math.max(newestSeen, a.createdAt);
        // Dedup by asset id BEFORE touching the file, so a re-scan over a huge /
        // iCloud library never re-downloads originals it already backed up.
        const row = rowsById.get(a.id);
        if (row?.status === "uploaded") {
          // Backed up before Live Photo pairing existed (or its pair failed):
          // the still is done, but its motion half may still be owed.
          if (owesPairProbe(a, row, rowsById, activeLocalIds)) pairBackfill.push(a);
          continue;
        }
        if (row?.status === "skipped_large") continue;
        // The system is uploading this one already (an earlier window queued it).
        if (row?.status === "queued") continue;
        // Give up on a permanently-failing asset: past the cap, stop re-hashing
        // and re-uploading it every run. It stays `error` permanently (visible
        // in the Backup screen's Failed count) - there is no retry/reset path,
        // so this asset is never attempted again by a later run.
        if (row?.status === "error" && (row.attempts ?? 0) >= MAX_BACKUP_ATTEMPTS) continue;
        if (activeLocalIds.has(a.id)) continue; // already has a live backup upload in flight - don't re-enqueue
        if (row?.status === "pending" && !free.has(a.id)) continue; // iOS is sending it for the extension
        // Fresh - materialize the file now (downloads an iCloud original just in
        // time). Skip if it can't be read (won't download / Limited access).
        const outcome = await readAsset(a);
        if (!outcome.asset) {
          if (outcome.reason === "empty") {
            // A file the device itself reports as 0 bytes. Uploading it would
            // store an empty "backup" of a real photo; re-checking it forever
            // costs a stat and a 1.5s wait every run. Record it with an attempt
            // so the cap above eventually retires it, and leave it visible in
            // the Failed count where the user can see it.
            await upsertAsset({ workspace_id: workspaceId, local_id: a.id, filename: a.filename, size: 0, created_at: a.createdAt });
            await setStatus(workspaceId, a.id, "error", {
              lastError: t("backup.error.thisFileIsEmptyOnThisDevice"), incAttempts: true,
            });
          }
          else if (owed && Platform.OS === "android") {
            // The row outlived its file (deleted, or moved off the phone).
            // Nothing downloads on Android, so this is a try, and at the cap
            // the row shows up as failed instead of being read on every wake.
            await bumpAttempts(workspaceId, a.id, t("backup.error.couldNotReadThisItemFromTheLibrary"), "unreadable");
          }
          // iCloud original would not download / Limited access - retried next
          // run, and surfaced on the dashboard so it is never a silent skip.
          summary.unreadable += 1;
          continue;
        }
        const resolved = outcome.asset;
        await upsertAsset({ workspace_id: workspaceId, local_id: a.id, filename: a.filename, size: resolved.size, created_at: a.createdAt });
        if (!row) {
          // Open to the extension from the moment it is in the ledger.
          if (!(await claim([a.id])).has(a.id)) continue;
          idle.add(a.id);
        }
        // The size cap can only be applied here - size is unknowable until the
        // file is materialized. Over the cap the row is marked and leaves the
        // pending count for good, so later runs drop it in the id-dedup check
        // above without re-downloading the original.
        if (filters.maxBytes != null && resolved.size > filters.maxBytes) {
          await setStatus(workspaceId, a.id, "skipped_large", {
            lastError: t("backup.label.largerThanYourMaxBytesByteLimit", { maxBytes: localDigits(filters.maxBytes) }),
          });
          summary.skippedLarge += 1;
          continue;
        }
        fresh.push(resolved);
      }

      // Live Photo backfill for stills already on the server. Bounded per run;
      // whatever is left is picked up by the next one, since only probed stills
      // get marked.
      const pairs: { item: UploadItem; localId: string }[] = [];
      for (const a of pairBackfill) {
        if (cutShort()) break;
        // A pair that has a row and did not get through is bounded by its tries.
        if (livePhotoProbes >= LIVE_PHOTO_BACKFILL_PER_RUN && !(workerWindow && owed)) break;
        livePhotoProbes += 1;
        // The still is already uploaded, so the batch item here is a bare
        // ScannedAsset with no uri. iOS resolves the pair by PHAsset id alone;
        // Android has to read the file's own bytes, so it needs the still
        // materialized first - same just-in-time resolve the normal upload
        // path uses.
        const withUri = Platform.OS === "android" ? { ...a, uri: (await resolveAsset(a)).asset?.uri } : a;
        const item = await stageLivePhotoPair(withUri);
        if (item) pairs.push({ item, localId: livePhotoLedgerId(a.id) });
        // The pair has a row and its file is not to be had: a try, or the row
        // would be looked for on every run.
        else if (rowsById.has(livePhotoLedgerId(a.id))) {
          await bumpAttempts(workspaceId, livePhotoLedgerId(a.id), t("backup.error.couldNotReadThisItemFromTheLibrary"), "unreadable");
        }
      }
      const pairedOnly = await claimItems(pairs);
      if (pairedOnly.length > 0) {
        useUploadStore.getState().enqueue(pairedOnly.map((e) => e.item));
        startUploads();
        summary.enqueued += pairedOnly.length;
      }

      if (fresh.length === 0) return;

      // 2. Fingerprint + server dedup check.
      const fps = new Map<string, string>(); // localId -> fingerprint
      for (const a of fresh) {
        try { fps.set(a.id, await computeFingerprint(a.uri, a.size)); } catch { /* leave unfingerprinted; retry later */ }
      }
      const existing = await checkFingerprints(workspaceId, Array.from(new Set(fps.values())));

      // 3. Classify each fresh asset.
      const toSend: { item: UploadItem; localId: string }[] = [];
      for (const a of fresh) {
        const fp = fps.get(a.id);
        if (fp && existing[fp]) {
          // Already on the server (another device / reinstall) - link, no upload.
          await setStatus(workspaceId, a.id, "uploaded", { remoteFileId: existing[fp], fingerprint: fp });
          summary.deduped += 1;
          continue;
        }
        if (a.size > MAX_SINGLE_SHOT) {
          if (fp) await setStatus(workspaceId, a.id, "pending", { fingerprint: fp });
          pendingLarge.push({ asset: a, fp: fp ?? null });
          idle.delete(a.id);
          continue;
        }
        const folderId = await resolveBackupFolder(workspaceId, a.createdAt);
        uploadSeq += 1;
        const uploadId = `bk_${a.id}_${uploadSeq}`;
        // Register with the real asset localId directly (not by parsing uploadId
        // back apart) - PHAsset local identifiers can themselves contain `_`,
        // which would make id-parsing fragile.
        registerBackupUpload(uploadId, workspaceId, a.id);
        toSend.push({ localId: a.id, item: {
          id: uploadId,
          name: a.filename,
          uri: a.uri,
          size: a.size,
          mime: mimeForFilename(a.filename, a.mediaType),
          folderId,
          workspaceId: workspaceId,
          status: "queued",
          progress: 0,
          // The asset's own dates, so the photo lists under the day it was
          // taken rather than the day this backup ran.
          sourceCreatedAt: a.createdAt,
          sourceModifiedAt: a.modifiedAt,
        } });
        if (fp) await setStatus(workspaceId, a.id, "pending", { fingerprint: fp });

        // Live Photos carry a second, paired video that expo-media-library never
        // surfaces - without this the motion half is silently dropped. It rides
        // along as a sibling in the same folder, under its own ledger row so it
        // dedupes and retries like any other asset.
        if (a.mediaType === "photo" && !rowsById.get(livePhotoLedgerId(a.id))) {
          const pairedItem = await stageLivePhotoPair(a, folderId);
          if (pairedItem) toSend.push({ localId: livePhotoLedgerId(a.id), item: pairedItem });
        }
      }

      const toEnqueue = await claimItems(toSend);
      if (toEnqueue.length > 0) {
        for (const e of toEnqueue) idle.delete(e.localId);
        useUploadStore.getState().enqueue(toEnqueue.map((e) => e.item));
        startUploads();
        summary.enqueued += toEnqueue.length;
        const done = summary.deduped + summary.largeUploaded;
        const seen = summary.scanned || 1;
        updateBackupService(t("backup.label.backingUpEnqueuedItems", { enqueued: localDigits(summary.enqueued) }), (done + summary.enqueued) / seen);
      }
    } catch (e) {
      // The mobile platform switch is off (client.ts already recorded
      // this for MaintenanceScreen the moment the response came back).
      // Not an asset failure - the server is refusing every gated request
      // right now - so halt the run: raise the run-local flag (the guard at
      // the top of onBatch makes every later batch a no-op, so no further
      // API call is made) and stop here rather than letting this rejection
      // propagate out of onBatch, out of scanAssets(), and out of runBackup()
      // itself as a failed promise. Nothing here has touched the ledger yet
      // for this batch's not-yet-classified assets, so they stay pending and
      // are picked back up by the next run untouched.
      if (e instanceof ApiError && e.code === "surface_disabled") {
        haltedForMaintenance = true;
        return;
      }
      throw e;
    } finally {
      await releaseForApp(workspaceId, [...idle]);
    }
  };

  /**
   * What earlier runs opened and did not finish, handed to the same pipeline
   * as a scan batch. An incremental scan looks only past its watermark, and a
   * file imported with an old date is never past it.
   */
  const planOwedRows = async (): Promise<void> => {
    await retireExhausted(workspaceId, MAX_BACKUP_ATTEMPTS);
    if (!worker) {
      const rows = await listOwed(workspaceId, OWED_ROWS_PER_RUN, MAX_BACKUP_ATTEMPTS);
      await planRows(rows, new Set(rows.map((r) => r.local_id)));
      return;
    }
    // The whole library can be in the ledger and not sent yet, and no scan
    // finds it a second time: all of it is this run's, as far as it gets.
    const ids = await listOwedIds(workspaceId, MAX_BACKUP_ATTEMPTS);
    const known = new Set(ids);
    for (let i = 0; i < ids.length; i += OWED_BATCH) {
      if (cutShort()) return;
      const chunk = ids.slice(i, i + OWED_BATCH);
      const rows = await getAssetsBulk(workspaceId, chunk);
      await planRows(chunk.flatMap((id) => rows.get(id) ?? []), known);
    }
  };

  /** `known`: every row this run is going to look at. */
  const planRows = async (rows: LedgerRow[], known: Set<string>): Promise<void> => {
    const assets: ScannedAsset[] = [];
    for (const r of rows) {
      let row: LedgerRow | null = r;
      if (r.local_id.endsWith(PAIRED_VIDEO_SUFFIX)) {
        // The motion half is reached through its still, which knows the pair.
        const stillId = r.local_id.slice(0, -PAIRED_VIDEO_SUFFIX.length);
        if (known.has(stillId)) continue;
        row = await getAsset(workspaceId, stillId);
      }
      if (!row) continue;
      // A failed row outlives a change of albums, and the ledger does not
      // know albums: with a selection in force the scan decides about it. A
      // scan that only fills the ledger does not, so there it is looked up.
      if (row.status === "error" && filters.albumMode === "include") {
        const album = worker ? await albumOfAsset(row.local_id) : null;
        if (album === null || !filters.albumIds.includes(album)) continue;
      }
      const asset: ScannedAsset = {
        id: row.local_id, filename: row.filename, createdAt: row.created_at, modifiedAt: 0,
        mediaType: mimeForFilename(row.filename, "photo").startsWith("video/") ? "video" : "photo",
      };
      if (assetPasses(asset, filters)) assets.push(asset);
    }
    for (let i = 0; i < assets.length; i += OWED_BATCH) {
      if (cutShort()) return;
      const chunk = assets.slice(i, i + OWED_BATCH);
      for (const a of chunk) fromLedger.add(a.id);
      await onBatch(chunk, true);
    }
  };

  /**
   * Uploads Android's worker opened and did not see the end of. The server is
   * asked about them before anything is sent, or every handover in the middle
   * of a group would send its photos twice. Best effort: what nobody could
   * tell is sent again.
   */
  const finishStartedUploads = async (): Promise<void> => {
    const rows = await listStartedUploads(workspaceId, BATCH_MAX);
    const ask: LedgerRow[] = [];
    for (const row of rows) {
      // Edited since then, it is another file. One that is gone from the phone
      // may still be stored whole.
      const file = (await resolveAsset({
        id: row.local_id, filename: row.filename, createdAt: row.created_at, modifiedAt: 0,
        mediaType: mimeForFilename(row.filename, "photo").startsWith("video/") ? "video" : "photo",
      })).asset;
      const fp = file ? await computeFingerprint(file.uri, file.size).catch(() => null) : null;
      if (fp !== null && fp !== row.fingerprint) await forgetStartedUpload(workspaceId, row.local_id, row.session_id as string);
      else ask.push(row);
    }
    if (ask.length === 0) return;
    let answer: Awaited<ReturnType<typeof completeDirect>>;
    try {
      answer = await completeDirect(ask.map((row) => ({
        session_id: row.session_id as string, fingerprint: row.fingerprint, source_created_at: row.created_at, source_modified_at: row.created_at,
      })));
    } catch (e) {
      if (e instanceof ApiError && e.code === "surface_disabled") throw e;
      return;
    }
    const bySession = new Map(ask.map((row) => [row.session_id as string, row]));
    for (const c of answer.completed) {
      const row = bySession.get(c.session_id);
      if (row) await setStatus(workspaceId, row.local_id, "uploaded", { remoteFileId: c.file_id, fingerprint: row.fingerprint });
    }
    for (const r of answer.refused) {
      const row = bySession.get(r.session_id);
      if (!row) continue;
      const o = classifyOutcome({ source: "complete", code: r.code, message: r.error, retryAfterS: r.retry_after_s ?? null });
      if (r.code === "busy") {
        unregistered.add(row.local_id);
        await holdStartedUpload(workspaceId, row.local_id, r.session_id, o.reason, Date.now() + (o.holdMs ?? DEFAULT_BUSY_HOLD_MS));
      } else if (o.verdict === "wait") {
        await forgetStartedUpload(workspaceId, row.local_id, r.session_id);
      } else {
        await requeueToPending(workspaceId, row.local_id, r.error, { code: o.reason });
        if (o.verdict === "fatal" && isFatalUploadError(r.error, r.code)) useUploadBlock.getState().setReason(r.error);
      }
    }
  };

  /**
   * The videos of Motion Photos that Android's worker sent: it knows a photo
   * without one, and leaves the others to be taken apart here. From the
   * ledger, because no scan comes back to a photo that is backed up. Every
   * photo looked at is marked, whatever became of its video, so this ends.
   */
  const backfillPairs = async (): Promise<void> => {
    const until = Math.min(deadlineAt(), Date.now() + PAIR_BACKFILL_MS);
    while (Date.now() < until && !cutShort()) {
      const rows = await listUploadedUnpaired(workspaceId, OWED_BATCH, { stillsOnly: true });
      if (rows.length === 0) return;
      const paired = await getAssetsBulk(workspaceId, rows.map((r) => livePhotoLedgerId(r.local_id)));
      const items: { item: UploadItem; localId: string }[] = [];
      for (const row of rows) {
        if (Date.now() >= until || cutShort()) break;
        const pairedId = livePhotoLedgerId(row.local_id);
        if (paired.has(pairedId) || mimeForFilename(row.filename, "photo").startsWith("video/")) {
          await markPairChecked(workspaceId, row.local_id);
          continue;
        }
        const still: ScannedAsset = { id: row.local_id, filename: row.filename, createdAt: row.created_at, modifiedAt: 0, mediaType: "photo" };
        const item = await stageLivePhotoPair({ ...still, uri: (await resolveAsset(still)).asset?.uri });
        if (item) items.push({ item, localId: pairedId });
      }
      const mine = await claimItems(items);
      if (mine.length > 0) {
        useUploadStore.getState().enqueue(mine.map((e) => e.item));
        startUploads();
        summary.enqueued += mine.length;
      }
      await waitForQueueRoom(deadlineAt);
    }
  };

  /**
   * The automatic full reconcile, from where the last one was cut off. The
   * library is paged newest first, so the photos captured between that place
   * and the start of the reconcile have been handled and are passed over; ones
   * taken since are not. Albums are walked one by one, each with its own place.
   */
  const reconcileLibrary = async (): Promise<boolean> => {
    let saved = await getScanProgress(workspaceId);
    let place = saved && Date.now() - saved.started_at < SCAN_RESUME_MAX_AGE_MS ? parseScanPlace(saved.cursor) : null;
    const albums: (string | null)[] = filters.albumMode === "include" && filters.albumIds.length > 0 ? filters.albumIds : [null];
    if (place && !albums.includes(place.album)) place = null;
    if (!place) {
      saved = null;
      await clearScanProgress(workspaceId).catch(() => {});
      await setScanProgress(workspaceId, { cursor: null });
    }
    const startedS = Math.floor((saved?.started_at ?? 0) / 1000);
    // What the cut-off reconcile planned and did not send is behind its place.
    if (place && !seedsOnly) await planOwedRows();
    const resumeAt = place ? albums.indexOf(place.album) : -1;
    for (let n = 0; n < albums.length; n += 1) {
      const album = albums[n];
      let before = Number.POSITIVE_INFINITY;
      if (place && n < resumeAt) before = Number.NEGATIVE_INFINITY;
      else if (place && n === resumeAt) before = place.before;
      let sinceSave = 0;
      let unsaved = false;
      const save = async (): Promise<void> => {
        await setScanProgress(workspaceId, { cursor: JSON.stringify({ album, before } satisfies ScanPlace) });
        sinceSave = 0;
        unsaved = false;
      };
      const whole = await scanAssets(async (batch) => {
        if (batch.length === 0) return true;
        const todo = batch.filter((a) => a.createdAt <= before || a.createdAt > startedS);
        for (const a of batch) newestSeen = Math.max(newestSeen, a.createdAt);
        if (todo.length > 0) await onBatch(todo);
        if (cutShort()) return false;
        const reached = batch[batch.length - 1].createdAt;
        if (reached >= before) return true;
        before = reached;
        sinceSave += todo.length;
        unsaved = true;
        if (sinceSave >= SCAN_PROGRESS_EVERY) await save();
        return true;
      }, { filters: album === null ? filters : { ...filters, albumIds: [album] } });
      if (unsaved && (cutShort() || !whole || n < albums.length - 1)) await save();
      if (!whole) return false;
      if (cutShort()) return true;
    }
    return true;
  };
  /** The full reconcile is over: the next one starts from the newest photo. */
  const finishReconcile = async (): Promise<void> => {
    if (fullScan) await clearScanProgress(workspaceId).catch(() => {});
  };

  // Advance the incremental-scan watermark only when the scan actually ran to
  // completion - a canceled or blocked run must not skip assets forever. Where
  // the scan's whole job is to seed ledger rows (the background transport,
  // Android's worker window), those are in place now; the in-process path's
  // rows are only "handled" once the pump has uploaded them, so its advance
  // waits (see below).
  const seeded = async (): Promise<void> => {
    await advanceWatermark(workspaceId, newestSeen, { fullScan, now: nowS });
    await finishReconcile();
  };
  let scanCompleted: boolean;
  try {
    if (worker) await finishStartedUploads();
    if (!background && opts.auto && !fullScan && !opts.targetedAssets) await planOwedRows();
    if (opts.targetedAssets) {
      if (opts.targetedAssets.length > 0) await onBatch(opts.targetedAssets);
      scanCompleted = true;
    } else if (fullScan && opts.auto) {
      seeding = workerWindow;
      try { scanCompleted = await reconcileLibrary(); } finally { seeding = false; }
      if (workerWindow && scanCompleted && !cutShort()) {
        await seeded();
        await planOwedRows();
      }
    } else {
      scanCompleted = await scanAssets(async (batch) => { await onBatch(batch); return !cutShort(); }, {
        filters,
        ...(fullScan || !watermark ? {} : { createdAfter: Math.max(0, watermark.newestCreatedAt - WATERMARK_OVERLAP_S) }),
      });
    }
    if (workerWindow) await backfillPairs();
  } catch (e) {
    // Defense in depth: onBatch already catches a surface_disabled ApiError
    // itself (see above), so this should never actually trigger - but if a
    // future change to onBatch or scanAssets ever let one leak past it, this
    // still ends the run as a halt rather than a rejected runBackup() promise.
    if (e instanceof ApiError && e.code === "surface_disabled") {
      haltedForMaintenance = true;
      scanCompleted = false;
    } else {
      throw e;
    }
  }

  const scanWhole = scanCompleted && !cutShort();
  if (scanWhole && background) await seeded();

  // `haltedForMaintenance` gates this the same way it gates the scan above: a
  // paused mobile surface refuses init-batch, so planning and staging another
  // round would export iCloud originals only to be turned away.
  if (background && !cancelRequested && !haltedForMaintenance && !useUploadBlock.getState().reason) {
    // Inside a window a policy hold does not end the run: the settle has
    // happened, and the plan adapts (see planLimitsForHold). Outside one, a
    // hold ends it as before - the next trigger plans again.
    const inWindow = opts.window != null;
    // Downloads of iCloud originals are for runs with time: a relaunch
    // window has seconds, so its plan takes only what is on the phone.
    const defaultAllowNetwork = opts.window !== "relaunch";
    // Top up until the staging budget is full or nothing is left to plan. Past
    // the staging deadline the planner may still queue copies an earlier
    // window exported, so the calls go on until the window's real end.
    const planUntil = (): number => (opts.deadline?.signal?.aborted ? 0 : Math.max(deadlineAt(), opts.deadline?.hardEndMs ?? 0));
    // Only where there are minutes. In a window of seconds staging refuses a
    // download by itself, and the seconds are for the exports.
    if (bounded && (opts.window === "processing" || opts.window === "charge")) await classifyBeforePlanning(workspaceId, deadlineAt(), planUntil());
    while (!cancelRequested && !haltedForMaintenance && !useUploadBlock.getState().reason && Date.now() < planUntil()) {
      // Staging exports iCloud originals, so a policy hold (Wi-Fi dropped,
      // charger unplugged) has to stop it just as it stops the in-process
      // scan. The run ends here rather than parking: the next trigger plans
      // again, and the ledger rows are untouched.
      const hold = liveHold() ?? opts.hold ?? null;
      if (hold && !inWindow) break;
      const limits = hold ? planLimitsForHold(hold) : null;
      if (hold && !limits) break;
      const budget = {
        get deadlineMs() { return deadlineAt(); },
        get hardEndMs() { return opts.deadline?.hardEndMs; },
        inWindow,
        allowNetwork: limits ? limits.allowNetwork : defaultAllowNetwork,
        ...(limits?.allowsCellular !== undefined ? { allowsCellular: limits.allowsCellular } : {}),
        ...(limits?.maxFiles !== undefined ? { maxFiles: limits.maxFiles } : {}),
        ...(opts.deadline?.signal ? { signal: opts.deadline.signal } : {}),
      };
      let batch;
      try { batch = await queueNextBatch(workspaceId, budget); }
      catch { break; } // direct_unavailable or a network failure: the next run tries again (or falls back)
      summary.enqueued += batch.queued; summary.deduped += batch.deduped;
      planned += batch.planned ?? 0; stagingMs += batch.stagingMs ?? 0;
      summary.unreadable += batch.unreadable; summary.skippedLarge += batch.skippedLarge;
      for (const l of batch.large) {
        // A large row stays `pending` until this run's loop uploads it, so the
        // next batch can hand back the same staged file. Taking it twice would
        // upload it twice AND delete the staged copy from under the second
        // attempt, whose failure would then overwrite the `uploaded` row.
        if (stagedLargeUris.has(l.path)) continue;
        stagedLargeUris.add(l.path);
        pendingLarge.push({
          asset: {
            id: l.localId, filename: l.filename, createdAt: l.createdAt, modifiedAt: l.createdAt,
            mediaType: l.mime.startsWith("video/") ? "video" : "photo",
            uri: l.path, size: l.size,
          },
          fp: null,
          // PhotoKit's own type for the exported file; the extension can lie.
          mime: l.mime,
        });
      }
      // A window that queued nothing AND deduped nothing ends the loop: that
      // is how a denied library, a set upload block or a wholly unreadable
      // window comes back - not just `exhausted`. A window of files already
      // on the server is progress, though: they are now marked uploaded, so
      // the next window moves on. Stopping there ended a re-login's run one
      // 100-file window into an already-uploaded library (1.2.1 build 71).
      if ((batch.queued === 0 && batch.deduped === 0) || batch.exhausted) break;
      // A held window plans its one bounded batch and leaves the rest for a
      // window with power behind it.
      if (limits?.maxFiles !== undefined) break;
    }
  }

  for (const { asset, fp: plannedFp, mime: stagedMime } of pendingLarge) {
    // A policy hold parks the large-file loop between files too. The file
    // already mid-multipart finishes on whatever network it has, one part at a
    // time (getPartsInFlight in upload/pacing.ts).
    await waitForQueueRoom(deadlineAt);
    // Same rule as the scan: a fatal workspace error halts the run - don't
    // start another multi-minute multipart upload that is guaranteed to fail.
    // Nor past the window: a multipart upload is minutes, not seconds.
    if (Date.now() >= deadlineAt()) deadlinePassed = true;
    if (cutShort()) break;
    if (!(await claim([asset.id])).has(asset.id)) continue;
    let fp = plannedFp;
    // The transport hands large files back unhashed (it fingerprints only what
    // it queues itself), so hash the staged copy here - otherwise these files
    // would be the only ones never to get a server-dedup entry, and every
    // reinstall would upload them again.
    if (fp === null && stagedLargeUris.has(asset.uri)) {
      try { fp = await computeFingerprint(asset.uri, asset.size); } catch { /* leave unfingerprinted; retry later */ }
    }
    uploadSeq += 1;
    const uploadId = `bk_${asset.id}_${uploadSeq}`;
    try {
      const folderId = await resolveBackupFolder(workspaceId, asset.createdAt);
      if (cancelRequested) break; // Stop only drops what is in the store
      const item: UploadItem = {
        id: uploadId,
        name: asset.filename,
        uri: asset.uri,
        size: asset.size,
        mime: stagedMime ?? mimeForFilename(asset.filename, asset.mediaType),
        folderId,
        workspaceId,
        status: "uploading",
        progress: 0,
        sourceCreatedAt: asset.createdAt,
        sourceModifiedAt: asset.modifiedAt,
      };
      // Show large (multipart) uploads in the dock too. NOT registered with the
      // completion subscription - this loop owns the item's ledger lifecycle, so
      // registering would double-record. The dock/stats read it from the store.
      useUploadStore.getState().enqueue([item]);
      const removal = watchRemoval(uploadId);
      const keep = leaseKeeper(workspaceId, asset.id);
      if (useUploadStore.getState().batchStartedAt == null) {
        useUploadStore.getState().setBatchStartedAt(Date.now());
      }
      // Reuse a session persisted from a prior killed/failed run (if any) so
      // resume is real: status_url reports the parts already stored server-side.
      const row = await getAsset(workspaceId, asset.id);
      const stored: ResumableSession | null = row?.mp_session ? JSON.parse(row.mp_session) : null;
      // A video edited since then is another file: its parts do not go together
      // with those that are up.
      const savedSession = stored?.fileSize != null && stored.fileSize !== asset.size ? null : stored;
      const fileId = await uploadResumable(
        item,
        workspaceId,
        (p) => { keep(); useUploadStore.getState().patch(uploadId, { progress: p }); },
        {
          savedSession,
          onSession: (s) => setMpSession(workspaceId, asset.id, JSON.stringify(s)),
          signal: removal.signal,
          deadlineAt,
        },
      ).finally(removal.done);
      useUploadStore.getState().patch(uploadId, { status: "done", progress: 1, fileId });
      // Upload is source of truth - flip the ledger FIRST. If recordFingerprint
      // below throws, the asset stays correctly "uploaded" instead of falling
      // into the catch below, which would otherwise mark it "error" AND (if
      // the session were already cleared first) re-init the multipart from
      // part 1, leaking a duplicate large upload.
      await setStatus(workspaceId, asset.id, "uploaded", { remoteFileId: fileId });
      if (fp) {
        try {
          await recordFingerprint(workspaceId, fp, fileId);
        } catch {
          // server-dedup entry missed; same-device guard already holds
        }
      }
      // Clear the session now - the multipart upload completed server-side
      // and the ledger already reflects success.
      await setMpSession(workspaceId, asset.id, null);
      // Queued, not deleted - the whole run is offered to the OS in one prompt
      // below, rather than one confirmation dialog per photo.
      queueDeleteAfterBackup(asset.id);
      useUploadStore.getState().foldSettledBk(); // large uploads fold too - RAM stays flat
      summary.largeUploaded += 1;
    } catch (e) {
      // Stopped, which is no failure of the file and costs it no attempt. The
      // session stays in the ledger: the next run goes on from there.
      if (cancelRequested) continue;
      // Out of time part-way: no failure either. The row stays pending with
      // its session, and the next window sends the parts that are left.
      if (e instanceof UploadWindowClosedError) {
        deadlinePassed = true;
        useUploadStore.setState((s) => ({ items: s.items.filter((i) => i.id !== uploadId) }));
        continue;
      }
      const msg = e instanceof Error ? e.message : t("backup.error.largeUploadFailed");
      await forgetFolderIfGone(workspaceId, asset.createdAt, msg);
      // The mobile platform switch is off (client.ts already recorded this
      // for MaintenanceScreen the moment the response came back). Not this
      // asset's failure - the server is refusing every gated request right
      // now - so halt the run (the loop's guard above exits before the next
      // large file) without spending one of the asset's five attempts, or
      // counting it in the run's failure tally, on a pause that has nothing
      // to do with the file itself. Checked BEFORE the store is patched: the
      // item must not be shown as a failed upload either. It re-enters the
      // scan untouched next run, and the next scheduled run retries - no
      // upload block, so the background task is not parked until a manual tap.
      if (e instanceof ApiError && e.code === "surface_disabled") {
        haltedForMaintenance = true;
        continue;
      }
      useUploadStore.getState().patch(uploadId, { status: "error", error: msg });
      // A workspace-fatal failure (quota / membership / permission) blocks the
      // run - the loop's guard exits before the next large file, and auto
      // backups stay paused until a manual retry (same as the small-file path).
      if (isFatalUploadError(msg, e instanceof ApiError ? e.code : null)) {
        useUploadBlock.getState().setReason(msg);
      }
      // Failure - KEEP mp_session (do not clear). The asset re-enters the
      // scan as "error" next runBackup, and uploadResumable will reuse the
      // saved session via status_url, skipping the parts already stored
      // instead of restarting from part 1 and leaking a second session.
      // What the failure says decides what the row pays, as for small files: a
      // lost connection or a busy server costs it nothing.
      const o = classifyOutcome({ source: "pump", error: e, message: msg });
      if (o.verdict === "wait") {
        await requeueToPending(workspaceId, asset.id, msg, {
          charge: false, reason: o.reason, until: o.holdMs ? Date.now() + o.holdMs : null, code: o.reason,
        });
      } else {
        await setStatus(workspaceId, asset.id, "error", { lastError: msg, errorCode: o.reason, incAttempts: true });
      }
      summary.largeFailed += 1;
    }
    // Uploaded or failed, this run is finished with the staged copy - drop it
    // so the staging directory does not fill up with files nothing will read
    // again. Best effort: a failed delete just leaves a file behind.
    if (stagedLargeUris.delete(asset.uri)) {
      releaseStagedLarge([asset.uri]);
      await backgroundUploadNative()?.removeStaged([asset.uri]).catch(() => {});
    }
  }
  // Whatever the loop broke before reaching still holds a staged copy, and its
  // ledger row is untouched - the next run stages it again from the library.
  if (stagedLargeUris.size > 0) {
    releaseStagedLarge([...stagedLargeUris]);
    await backgroundUploadNative()?.removeStaged([...stagedLargeUris]).catch(() => {});
    stagedLargeUris.clear();
  }
  // Sent, failed or not reached: none of them is in this run's hands any more.
  await releaseForApp(workspaceId, pendingLarge.map((l) => l.asset.id));
  // Reset the speed/ETA clock if the whole run (small + large) has drained.
  if (!useUploadStore.getState().items.some((i) => i.status === "uploading" || i.status === "queued")) {
    useUploadStore.getState().setBatchStartedAt(null);
  }

  // The in-process path's watermark: only once everything the scan planned
  // has left the pump. Advancing at the end of the scan hid the rows the
  // pump had not reached yet - a window that closed with 119 items queued
  // left them `pending` but older than the watermark, out of every
  // incremental scan for a day. A run cut short (Stop, a hold, the window,
  // a block) advances nothing, and the watermark never passes a row that
  // failed with tries left, small or large.
  if (scanWhole && !seedsOnly && !cutShort()) {
    const generation = cutGeneration;
    const advance = async () => {
      // The queue was emptied by hand (Stop, the window closing) rather than
      // drained: those rows are still owed.
      if (cutGeneration !== generation) return;
      if (unsettledBkCount() > 0) return;
      // The last items left the queue a moment ago; their rows are written now.
      await whenCompletionsRecorded();
      const owed = await oldestOwedCreatedAt(workspaceId, newestSeen, MAX_BACKUP_ATTEMPTS);
      await advanceWatermark(workspaceId, owed == null ? newestSeen : Math.max(0, Math.min(newestSeen, owed - 1)), { fullScan, now: nowS });
      await finishReconcile();
    };
    if (unsettledBkCount() === 0) {
      await advance();
    } else {
      // Not awaited: runBackup resolves at the end of the scan, as it always
      // has, and the queue drains behind it.
      void drainPump(deadlineAt()).then(advance).catch(() => {});
    }
  }

  // One batched OS prompt for everything this run backed up, instead of one per
  // photo. Runs before the history row so a declined prompt is still a
  // completed backup.
  //
  // Only in the foreground. `deleteAssetsAsync` raises an OS confirmation
  // dialog, and a background relaunch (the hourly task, or the few seconds iOS
  // gives the app when a background upload finishes) has nobody to see it: the
  // prompt goes to a screen that is not there, and the call sits unanswered
  // until the OS kills the process - taking the rest of the settle chain with
  // it. The queue is module state and is NOT cleared here, so everything this
  // run backed up is offered in one prompt by the next foreground run.
  if (AppState.currentState === "active") {
    await flushDeleteAfterBackup();
  }

  useBackupRun.getState().setLastUnreadable(summary.unreadable);
  // Before startUpload, which is what arms the drain check: the jobs this run
  // handed to iOS are not in the upload store, so without this count the check
  // would read the run as drained and end it on the spot.
  if (background) {
    let held = 0;
    try { held = await queuedJobCount(); } catch { held = 0; }
    useBackupRun.getState().setBackgroundJobs(held);
  }
  if (summary.enqueued > 0) {
    useBackupRun.getState().startUpload();
    // Everything this run enqueued may already have settled while the scan was
    // still going - in which case no further settle event is coming and the
    // completion subscription, which now ignores drains before this point,
    // would leave the run (and its notification) up forever.
    settleRunIfDrained();
  } else {
    useBackupRun.getState().idle();
  }
  // Only record a history row when the run actually did something - otherwise
  // the hourly background task + debounced media-change events would keep
  // inserting empty "nothing new" rows and flood Recent activity. A manual
  // no-op run still updates "Last run" via the screen's setLastRunAt, so the
  // user still gets feedback - just no clutter row.
  if (summary.enqueued + summary.deduped + summary.largeUploaded + summary.largeFailed + summary.skippedLarge > 0) {
    await recordBackupRun({
      workspace_name: workspaceName ?? null,
      uploaded: summary.enqueued + summary.largeUploaded,
      deduped: summary.deduped,
      skipped_large: summary.skippedLarge,
      failed: summary.largeFailed,
      at: Math.floor(Date.now() / 1000),
    });
  }

  summary.planned = planned;
  summary.stagingMs = stagingMs;
  return summary;
}
