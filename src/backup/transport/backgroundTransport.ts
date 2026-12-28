import {
  backgroundUploadNative, stageAssets, readFinishedJobs, ackFinishedJobs,
  STAGING_MAX_BYTES, STAGING_MAX_FILES, VIDEO_SLOT_MAX_FILES, VIDEO_SLOT_MAX_BYTES,
  type Job, type StageFailure, type StagedFile, type StageOptions, type StageRequest,
} from "../../../modules/dosya-background-upload";
import {
  listPlannable, listByStatus, markQueued, setStatus, getByJobIds, requeueToPending,
  upsertAsset, markPairChecked, getAssetsBulk, bumpAttempts, distinctWorkspaceIds,
  listUploadedUnpaired, retireExhausted, setStagedPath, listPendingStagedPaths, setNeedsDownload,
  type LedgerRow,
} from "../ledger";
import {
  initBatch, completeDirect, DirectUnavailableError, WritesPausedError, isInitBatchOutage, isWritesPaused, writesPausedRetryAfterS,
  type InitBatchEntry,
} from "../directApi";
import { classifyOutcome, isCompletedElsewhere, type Outcome } from "./outcomes";
import { chainRetirementSwitch, decideChainRetirement } from "../chainRetirement";
import { readChainRetirementInput } from "../extensionStats";
import { appLeaseUntil, claimForApp, releaseForApp } from "../leases";
import { computeFingerprint } from "../fingerprint";
import { checkFingerprints, resignDirect } from "../api";
import { resolveBackupFolder } from "../folders";
import { livePhotoLedgerId, isLivePhotoLedgerId } from "../livePhoto";
import { backupLocalIdsInStore } from "../completion";
import { queueDeleteAfterBackup } from "../cleanup";
import { hasPhotoAccess } from "../scanner";
import { mimeForFilename } from "../mime";
import { useBackupSettings } from "../settings";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadBlock } from "@/upload/uploadBlock";
import { t } from "@/lib/i18n";
import { getItem, setItem } from "@/lib/keychain";
import { usePacing } from "@/upload/pacing";
import { isFatalUploadError } from "@/upload/controller";
import { ApiError } from "@/api";
import { localDigits } from "@/lib/format-locale";

/**
 * The largest staged file handed to iOS as one background PUT. Anything above
 * goes back to the caller for the in-process multipart upload.
 *
 * This used to be the orchestrator's 50 MB multipart threshold, which sent
 * every ordinary phone video to the in-process uploader - and that uploader
 * only runs while the app is open. iOS suspends it seconds after the person
 * leaves, so a video-heavy library uploaded only during app visits (a 30 GB
 * library took two weeks, 2026-12). The presigned PUT init-batch hands out
 * takes any declared size up to R2's single-object ceiling (5 GiB); 4 GiB
 * keeps clear of it. Larger files are rare enough to stay on multipart.
 */
const MAX_BACKGROUND_SINGLE_SHOT = 4 * 1024 * 1024 * 1024;
/** Same as the orchestrator's; an imported value would create a cycle. */
const MAX_BACKUP_ATTEMPTS = 5;
/** Files staged per native call: bounded so a 20-second relaunch window still
 * gets a batch out, and so a deadline is checked between calls. Staging runs
 * the exports sequentially - one iCloud original can take tens of seconds - so
 * this stays small, and the deadline is looked at that much more often. */
const STAGE_CHUNK = 10;
/** The API refuses more than this many entries in one init-batch or
 * complete-direct call, and `initBatch` silently slices to it - so the batch
 * is cut here, where the leftovers still get their own call. */
const BATCH_MAX = 200;
/** How many ANSWERED settles a finished session may go without the API
 * acknowledging its object before the upload is given up on and retried from
 * scratch. A settle whose complete-direct call never got through is not one. */
const AWAITING_MAX_ASKS = 10;
/** Stills already backed up that one batch may ask "are you a Live Photo?".
 * Each is a native probe and, for a real pair, an export and an upload, so a
 * big library is caught up over many batches rather than one very long one. */
const LIVE_PHOTO_BACKFILL_PER_RUN = 25;
/**
 * What a bounded window has left after its staging deadline: fingerprinting,
 * the dedup check, one init-batch call and the enqueue all run past it. The
 * same figure the wake-up path subtracts when it computes the deadline, so a
 * budget without `hardEndMs` closes where the window really closes.
 */
const POST_STAGING_MARGIN_MS = 8_000;
/** The in-flight calls are abandoned this long before the window closes, so
 * the ledger writes that follow an answer still land inside it. */
const ABORT_MARGIN_MS = 2_000;
/** One init-batch round trip on a phone network, set aside when the staging
 * budget is sized from the time left. */
const INIT_ROUND_TRIP_MS = 5_000;
/** Staged copies a window may hand to the next one on pending rows. Bounded
 * because carried bytes count against the staging budget until they are
 * queued or removed. */
const CARRY_MAX_FILES = 50;
/** How far ahead of its `expires_at` a queued job is re-signed: a link that
 * runs out while iOS is mid-transfer fails that transfer. */
const EXPIRY_MARGIN_MS = 60_000;

/** Strikes against the direct endpoint decay: three outages spread over a
 * day are not an outage. */
const STRIKE_DECAY_MS = 15 * 60 * 1000;
const INIT_OUTAGE_STRIKES = 3;
/** How long a workspace stays on the in-process path after three unanswered
 * init-batch calls in a row, and after the server said the workspace cannot
 * use direct upload at all. */
const UNAVAILABLE_AFTER_OUTAGE_MS = 60 * 60 * 1000;
const UNAVAILABLE_AFTER_DIRECT_MS = 24 * 60 * 60 * 1000;
/** A full device or staging folder clears itself as settles remove copies;
 * planning is held this long, or until the folder is seen to have shrunk. */
const NOSPACE_HOLD_MS = 60 * 60 * 1000;
/** A re-sign route the server does not have yet is not asked again for a day. */
const RESIGN_DISABLED_MS = 24 * 60 * 60 * 1000;

/** Per-file staging time, smoothed. The defaults stand until the native side
 * has reported a few exports; the smoothing weight is the newest sample's. */
const STAGE_TIMING_KEY = "dosya.backup.stageTiming";
const DEFAULT_PHOTO_STAGE_MS = 800;
const DEFAULT_VIDEO_STAGE_MS = 6_000;
/** No single export moves the figures past these. A window's staging time is
 * about 12 s after its reserve, and a figure above that would size every
 * later batch to nothing, with no new sample ever to correct it. */
const MAX_PHOTO_STAGE_MS = 3_000;
const MAX_VIDEO_STAGE_MS = 12_000;
const EWMA_ALPHA = 0.3;

export interface StageBudget {
  /** Date.now() past which no new staging starts. Infinity outside a window. */
  deadlineMs: number;
  /**
   * Date.now() at which the window closes for good and the process is
   * suspended. The calls still in flight are abandoned shortly before it.
   * Defaults to `deadlineMs` plus the usual post-staging margin; ignored (no
   * bound at all) when `deadlineMs` is not finite.
   */
  hardEndMs?: number;
  /**
   * Whether an original that is not on the device may be downloaded for the
   * export. Defaults to false inside a bounded window and true outside one.
   * When false, rows already known to need a download are not listed.
   */
  allowNetwork?: boolean;
  /** Whether the queued jobs may run over mobile data; the Wi-Fi setting
   * (and the one-run override) decide when not given. */
  allowsCellular?: boolean;
  /** Fires when the window closes before its time (the system took it back,
   * or the person ended the session): the calls in flight are abandoned at
   * once and the exports already made stay on their rows. */
  signal?: AbortSignal;
  /** At most this many rows in this batch, below the staging room. */
  maxFiles?: number;
  /** Whether the OS gave this window. A run with the app on the screen can
   * have a deadline too, and is still the user's. */
  inWindow?: boolean;
}

/** A staged file too big for one PUT: the caller uploads it in-process from
 * `path`, which is the staged copy, not the library asset. */
export interface LargeStagedFile {
  localId: string;
  path: string;
  size: number;
  filename: string;
  /** The type PhotoKit gave the exported file: the extension can lie (a HEVC
   * export of a `.bin`-named asset), so the caller uploads with this. */
  mime: string;
  createdAt: number;
}

export interface BatchOutcome {
  queued: number;
  deduped: number;
  unreadable: number;
  skippedLarge: number;
  large: LargeStagedFile[];
  /**
   * Nothing more can be planned for this workspace right now: either the
   * staging directory has no room left, the workspace is under a timed hold,
   * or the ledger handed back fewer plannable rows than were asked for and
   * every one of them was attempted. False whenever rows were left unstaged
   * (deadline, upload block, staging budget), since those are still plannable
   * this second.
   */
  exhausted: boolean;
  /** Pending rows past the attempt cap flipped to `error` before planning,
   * so they show on the Failed screen instead of hiding in the queue. */
  retired?: number;
  /** Rows the native side was asked to stage. */
  planned?: number;
  /** Time spent exporting them, in ms, as the native side measured it. */
  stagingMs?: number;
}

/**
 * Workspaces the direct transport is not used for, each until a time: an hour
 * after three unanswered init-batch calls, a day after the server said the
 * workspace cannot use direct upload (EU bucket). The orchestrator falls back
 * to the in-process path for them meanwhile.
 */
const unavailableWorkspaces = new Map<string, number>();

/**
 * `init-batch` calls that could not be answered at all (5xx, or no response),
 * per workspace, with when the last one happened. Reset by the first call
 * that IS answered, and forgotten after `STRIKE_DECAY_MS` of quiet.
 *
 * Without this a direct endpoint that is down leaves backup doing nothing at
 * all: every run stages a batch, fails to open sessions for it and ends -
 * while the in-process uploader, which talks to a different route, would have
 * worked the whole time. At the third strike the workspace is marked
 * unavailable for an hour and the next `runBackup` takes the in-process path.
 */
const initFailures = new Map<string, { strikes: number; at: number }>();

/** Workspaces whose server asked for a pause (writes paused, Retry-After),
 * until the time it named. No strike, no attempt charged to any row. */
const workspaceHolds = new Map<string, number>();

/**
 * Set when staging answered `nospace`: the device, or the staging folder, is
 * full. Planning waits an hour, or less if the folder is seen to have shrunk
 * below where it stood when the hold was set (settles remove staged copies).
 * Never a persisted upload block: a full folder empties itself.
 */
let nospaceHold: { until: number; bytes: number } | null = null;

/** When the re-sign route answered 404, it is not asked again before this. */
let resignDisabledUntil = 0;

/** Whether the window that ends at `until` leaves a workspace's rows to the
 * photo library's extension. Asked once per window, not per batch. */
const chainRests = new Map<string, { until: number; retire: boolean }>();

/** Smoothed staging time per file kind, in ms, loaded once per process. */
const stageTiming = { photoMs: DEFAULT_PHOTO_STAGE_MS, videoMs: DEFAULT_VIDEO_STAGE_MS };
let stageTimingLoaded: Promise<void> | null = null;

/**
 * Sessions iOS has finished but the API could not yet register, mapped to how
 * many answered settles have asked about them, and a time before which the
 * next ask is pointless (`busy` with a retry-after).
 *
 * Their results are not acknowledged, so a new process reads them again; on a
 * binary whose drain removes what it reads, this map is all that is left of
 * them, and without it the row would sit `queued` forever.
 * Every `settleFinishedJobs` folds these back into its own complete-direct
 * batch, and gives up on one after `AWAITING_MAX_ASKS` answered tries.
 */
const awaitingObject = new Map<string, { asks: number; notBefore: number }>();

/**
 * Finished jobs whose upload failed as far as iOS knows, while the server
 * could not be asked whether the file arrived after all. Their rows stay
 * queued and their results unacknowledged; the next settle asks again.
 */
const unansweredFailures = new Set<string>();

/**
 * One batch at a time PER WORKSPACE: a second caller for the same workspace
 * (the media-change listener firing while the background task runs) joins the
 * batch in flight instead of planning a second one over the same rows.
 *
 * Keyed by workspace, because the guard is not a lock on the device: a run for
 * another workspace would otherwise be handed an outcome planned over rows
 * that are not its own. The joiner gets that outcome with `large` emptied -
 * the staged large files belong to the caller that planned them, and two
 * callers uploading one staged path in parallel would race two multiparts and
 * delete the file out from under each other.
 */
const inFlight = new Map<string, Promise<BatchOutcome>>();

/**
 * Staged copies handed to a caller in `large` and not yet given back.
 *
 * They have no `queued` ledger row (the row stays pending until the caller's
 * multipart upload finishes), so nothing else in the ledger can name them and
 * `sweepStagedOrphans` would read them as abandoned and delete the file out
 * from under a multipart upload that can run for minutes. The caller releases
 * them with `releaseStagedLarge` when it is done with the copy.
 */
const heldLargePaths = new Set<string>();

/** The caller is finished with staged copies it was handed in `large`: they
 * are orphans from here on and the sweep may take them. */
export function releaseStagedLarge(paths: string[]): void {
  for (const p of paths) heldLargePaths.delete(p);
}

/**
 * One settle at a time, for the whole process.
 *
 * The finished results are read in one go, so two settles running together
 * would split one batch of results across two complete-direct calls - and the
 * second would find `awaitingObject` mid-update. The callers cannot arrange
 * this between themselves: the wake-up paths chain their settles in
 * `background.ts`, but `runBackup` settles on its own account too, so the
 * guard has to live here, with the read.
 */
let settleChain: Promise<unknown> = Promise.resolve();

/** Test hook: a fresh process. Not used in app code. */
export function __resetTransportState(): void {
  unavailableWorkspaces.clear();
  awaitingObject.clear();
  unansweredFailures.clear();
  inFlight.clear();
  heldLargePaths.clear();
  initFailures.clear();
  workspaceHolds.clear();
  chainRests.clear();
  nospaceHold = null;
  resignDisabledUntil = 0;
  stageTiming.photoMs = DEFAULT_PHOTO_STAGE_MS;
  stageTiming.videoMs = DEFAULT_VIDEO_STAGE_MS;
  stageTimingLoaded = null;
  settleChain = Promise.resolve();
}

/** `livePhotoLedgerId` appends a fixed suffix; this takes it back off. */
const PAIR_SUFFIX = livePhotoLedgerId("");

/** The library asset id behind a ledger key (a pair's key names its still). */
function assetIdOf(ledgerId: string): string {
  return isLivePhotoLedgerId(ledgerId) ? ledgerId.slice(0, ledgerId.length - PAIR_SUFFIX.length) : ledgerId;
}

/**
 * The ledger key for a staged file. A Live Photo's paired video is staged
 * under its still's local id plus `kind`, but it gets its own ledger row (and
 * its own `client_ref`) so it dedupes, retries and reports like any other
 * asset.
 */
function ledgerKey(f: { localId: string; kind: "original" | "pairedVideo" }): string {
  return f.kind === "pairedVideo" ? livePhotoLedgerId(f.localId) : f.localId;
}

/** What a plannable row asks the native side to stage: a `#video` row is a
 * paired video being retried on its own, not a library asset id. */
function stageRequestFor(row: LedgerRow): StageRequest {
  return isLivePhotoLedgerId(row.local_id)
    ? { localId: assetIdOf(row.local_id), kind: "pairedVideo" }
    : { localId: row.local_id, kind: "original" };
}

/**
 * Whether the installed binary's `stage` takes the options argument. It
 * arrived in the same build as `relaunchWindowOpenedAt`; an older binary's
 * `stage` declares one parameter and a second is an argument-count error,
 * so the JS checks before sending one (an OTA bundle can be newer than the
 * binary it runs on).
 */
function supportsStageOptions(native: NonNullable<ReturnType<typeof backgroundUploadNative>>): boolean {
  return typeof native.relaunchWindowOpenedAt === "function";
}

/** Staging stops on these: the directory is full, or the device is. */
function haltsStaging(failed: StageFailure[]): boolean {
  return failed.some((f) => f.reason === "budget" || f.reason === "nospace");
}

/** A row's filename says whether its export is priced as a video. */
function isVideoRow(row: LedgerRow): boolean {
  return !isLivePhotoLedgerId(row.local_id) && mimeForFilename(row.filename, "photo").startsWith("video/");
}

/** The staging time this row is expected to cost. A row that already has a
 * staged copy costs nothing: the native side reuses the file as it stands. */
function expectedStageMs(row: LedgerRow): number {
  if (row.staged_path) return 0;
  return isVideoRow(row) ? stageTiming.videoMs : stageTiming.photoMs;
}

async function loadStageTiming(): Promise<void> {
  if (!stageTimingLoaded) {
    stageTimingLoaded = (async () => {
      try {
        const raw = await getItem(STAGE_TIMING_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw) as { photoMs?: unknown; videoMs?: unknown };
        if (typeof saved.photoMs === "number" && saved.photoMs > 0) stageTiming.photoMs = Math.min(saved.photoMs, MAX_PHOTO_STAGE_MS);
        if (typeof saved.videoMs === "number" && saved.videoMs > 0) stageTiming.videoMs = Math.min(saved.videoMs, MAX_VIDEO_STAGE_MS);
      } catch {
        // Defaults stand: the figures only size a batch.
      }
    })();
  }
  await stageTimingLoaded;
}

/** How long one export took, 0 when the binary does not say or the file was
 * already staged. */
function exportMs(f: StagedFile): number {
  return typeof f.elapsedMs === "number" && Number.isFinite(f.elapsedMs) && f.elapsedMs > 0 ? f.elapsedMs : 0;
}

/**
 * Feeds the native per-file export times into the smoothed figures. Only from
 * exports that were not allowed to download: the figures size windows that
 * take local originals, and the minute an iCloud original needs says nothing
 * about those. Each sample is capped as well, because an export the system
 * suspended half-way reports the hours it slept.
 */
function noteStageTimes(files: StagedFile[]): boolean {
  let changed = false;
  for (const f of files) {
    const ms = exportMs(f);
    if (ms <= 0) continue;
    const video = f.kind === "pairedVideo" || f.mime.startsWith("video/");
    const key = video ? "videoMs" : "photoMs";
    const sample = Math.min(ms, video ? MAX_VIDEO_STAGE_MS : MAX_PHOTO_STAGE_MS);
    stageTiming[key] = Math.round(stageTiming[key] * (1 - EWMA_ALPHA) + sample * EWMA_ALPHA);
    changed = true;
  }
  return changed;
}

function saveStageTiming(): void {
  void setItem(STAGE_TIMING_KEY, JSON.stringify(stageTiming)).catch(() => {});
}

/** The smoothed staging figures, for the caller sizing a window. */
export function stageTimingMs(): { photoMs: number; videoMs: number } {
  return { ...stageTiming };
}

function holdForNospace(bytesNow: number): void {
  nospaceHold = { until: Date.now() + NOSPACE_HOLD_MS, bytes: bytesNow };
}

/** The timed hold `wait` verdicts ask for, as `requeueToPending` options. */
function waitOptions(o: Outcome, now = Date.now()): { charge: false; reason: string; until: number | null; code: string } {
  return { charge: false, reason: o.reason, until: o.holdMs ? now + o.holdMs : null, code: o.reason };
}

/**
 * Runs `run` but gives up when `signal` fires. The underlying request is left
 * to end on its own (a fetch handed the same signal stops at once); what
 * matters here is that the planner stops waiting for it before the window
 * closes and writes what it knows.
 */
function bounded<T>(signal: AbortSignal | null, run: () => Promise<T>): Promise<T> {
  if (!signal) return run();
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort);
    run().then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function abortError(): Error {
  const e = new Error("The window closed before the server answered");
  e.name = "AbortError";
  return e;
}

export function backgroundTransportAvailable(workspaceId?: string): boolean {
  if (!backgroundUploadNative()) return false;
  if (!useBackupSettings.getState().settings.backgroundTransport) return false;
  if (!workspaceId) return true;
  const until = unavailableWorkspaces.get(workspaceId);
  if (until === undefined) return true;
  if (until > Date.now()) return false;
  unavailableWorkspaces.delete(workspaceId);
  return true;
}

/**
 * Whether iOS has finished jobs no settle has read yet. Results the API was
 * already asked about and could not register (or could not be asked about) are
 * left out: they stay with the native side until they are, and must not make
 * every job event settle again.
 */
export async function hasUnsettledResults(): Promise<boolean> {
  const native = backgroundUploadNative();
  if (!native) return false;
  return (await native.pending()).some((j) => (j.state === "done" || j.state === "failed") && !awaitingObject.has(j.jobId) && !unansweredFailures.has(j.jobId));
}

export async function queuedJobCount(): Promise<number> {
  const native = backgroundUploadNative();
  if (!native) return 0;
  return (await native.pending()).filter((j) => j.state === "queued" || j.state === "running").length;
}

/**
 * One batch: the oldest plannable rows that fit the staging budget are
 * staged, fingerprinted, deduped against the server, opened as direct
 * sessions and handed to iOS. Returns what it did and, in `large`, the staged
 * files over the single-shot cap, which the orchestrator's existing multipart
 * loop uploads in-process (their staged path is the upload source).
 *
 * Concurrent callers share one batch: planning twice over the same rows would
 * stage every file a second time.
 */
export function queueNextBatch(workspaceId: string, budget: StageBudget): Promise<BatchOutcome> {
  const joined = inFlight.get(workspaceId);
  if (joined) return joined.then((o) => ({ ...o, large: [] }));
  const run = planNextBatch(workspaceId, budget)
    // Only the paths that actually reach a caller are held: an outcome that
    // never returns (a throw) has already removed its staged copies.
    .then((o) => { for (const l of o.large) heldLargePaths.add(l.path); return o; })
    .finally(() => { if (inFlight.get(workspaceId) === run) inFlight.delete(workspaceId); });
  inFlight.set(workspaceId, run);
  return run;
}

/**
 * True when this window exports and queues no pending row: the photo library's
 * extension sends them. Everything that finishes work already under way goes
 * on, and so does the Live Photo backfill. Any doubt keeps the chain going.
 */
async function chainRestsUntil(workspaceId: string, windowEndMs: number): Promise<boolean> {
  if (!chainRetirementSwitch()) return false;
  const known = chainRests.get(workspaceId);
  if (known && Date.now() < known.until) return known.retire;
  const input = await readChainRetirementInput(workspaceId).catch(() => null);
  if (!input) return false;
  const { retire, reason } = decideChainRetirement(input);
  chainRests.set(workspaceId, { until: windowEndMs, retire });
  console.info(`[backup] relaunch chain ${retire ? "rests" : "queues"}: ${reason}`);
  return retire;
}

async function planNextBatch(workspaceId: string, budget: StageBudget): Promise<BatchOutcome> {
  const out: BatchOutcome = { queued: 0, deduped: 0, unreadable: 0, skippedLarge: 0, large: [], exhausted: false };
  const native = backgroundUploadNative();
  if (!native) return out;
  // Without photo access PhotoKit answers `unreadable` for every asset, which
  // would burn an attempt on each row and retire the whole library at the cap.
  if (!(await hasPhotoAccess())) return out;

  // The server asked this workspace to wait, and said until when.
  if ((workspaceHolds.get(workspaceId) ?? 0) > Date.now()) { out.exhausted = true; return out; }

  // A bounded window (a relaunch, the processing slot) has a deadline for
  // staging and a hard end a few seconds later, where iOS suspends the
  // process. Everything that talks to the server inside it is abandoned just
  // before that end, so the ledger is written with what is known rather than
  // killed mid-call. Outside a window there is no bound at all.
  const isBounded = Number.isFinite(budget.deadlineMs);
  const hardEndMs = isBounded ? (budget.hardEndMs ?? budget.deadlineMs + POST_STAGING_MARGIN_MS) : Number.POSITIVE_INFINITY;
  const timeLeft = (): boolean => Date.now() <= budget.deadlineMs;
  let abort: AbortController | null = null;
  let abortTimer: ReturnType<typeof setTimeout> | null = null;
  if (isBounded) {
    abort = new AbortController();
    const inMs = hardEndMs - ABORT_MARGIN_MS - Date.now();
    if (inMs <= 0) abort.abort();
    else abortTimer = setTimeout(() => abort?.abort(), inMs);
  }
  const closeEarly = (): void => abort?.abort();
  if (budget.signal) {
    abort ??= new AbortController();
    if (budget.signal.aborted) abort.abort();
    else budget.signal.addEventListener("abort", closeEarly);
  }
  const signal = abort?.signal ?? null;
  // An iCloud original is downloaded only where there is time to wait for
  // it. Outside a window nothing is asked of the native side that it did not
  // do before, so no options travel at all; inside one they travel only to a
  // binary that declares them (the functions added alongside them tell).
  const allowNetwork = budget.allowNetwork ?? !isBounded;
  const stageOptions: StageOptions = supportsStageOptions(native) && (isBounded || !allowNetwork)
    ? { ...(isBounded ? { deadlineMs: budget.deadlineMs } : {}), allowNetwork }
    : {};
  /** Whether this call's exports are local ones, and so worth learning from. */
  const learnsTiming = stageOptions.allowNetwork === false;
  const allowsCellular = (): boolean =>
    budget.allowsCellular ?? (!useBackupSettings.getState().settings.wifiOnly || usePacing.getState().policyOverride.wifi);

  // Ownership of every staged byte, so no path can be left behind by a throw:
  // a staged copy is either queued against a ledger row, handed back in
  // `large`, kept on a pending row for the next window, or removed.
  const stagedPaths = new Set<string>();
  const queuedPaths = new Set<string>();
  const removedPaths = new Set<string>();
  const keptPaths = new Set<string>();
  const remove = async (paths: string[]): Promise<void> => {
    const fresh = paths.filter((p) => !removedPaths.has(p) && !keptPaths.has(p));
    if (fresh.length === 0) return;
    for (const p of fresh) removedPaths.add(p);
    await native.removeStaged(fresh);
  };

  // The rows this batch works on, so the photo library's extension does not
  // take them too. Queueing a row ends its lease; the rest are let go below.
  const leased = new Set<string>();
  const claim = async (ids: string[]): Promise<Set<string>> => {
    const mine = await claimForApp(workspaceId, ids, appLeaseUntil(hardEndMs));
    for (const id of mine) leased.add(id);
    return mine;
  };

  try {
    const settings = useBackupSettings.getState().settings;
    await loadStageTiming();
    const usage = await native.stagingUsage();
    const usageBytes = usage.bytes + (usage.bigBytes ?? 0);
    if (nospaceHold) {
      // Lifted early when settles have visibly freed room since the hold.
      if (Date.now() >= nospaceHold.until || usageBytes < nospaceHold.bytes) nospaceHold = null;
      else { out.exhausted = true; return out; }
    }
    const roomFiles = Math.max(0, STAGING_MAX_FILES - usage.files);
    // Copies an earlier window exported and could not queue. They are in the
    // staging folder already, so they need neither room nor staging time.
    const carriedOver = (await listPendingStagedPaths(workspaceId)).length;
    const full = roomFiles === 0 || usage.bytes >= STAGING_MAX_BYTES;
    if (full && carriedOver === 0) {
      // Nothing more can go out until the jobs in flight settle and free room.
      out.exhausted = true;
      return out;
    }
    // Past the staging deadline only those copies can still go, while one
    // init-batch call fits before the calls are abandoned.
    const outOfStagingTime = !timeLeft();
    if (outOfStagingTime && (carriedOver === 0 || Date.now() + INIT_ROUND_TRIP_MS > hardEndMs - ABORT_MARGIN_MS)) return out;
    const carriedOnly = full || outOfStagingTime;

    // Halved against the staging room: every still may bring a paired video
    // with it, and one init-batch call carries at most BATCH_MAX entries. In
    // a bounded window, also no more than the time left can stage: the
    // window has to fit the exports AND one init-batch round trip, and a
    // batch that asks for a hundred photos in twenty seconds queues none.
    // The init-batch reserve gives way when it would leave room for nothing: a
    // window that starts late still sends what fits before its deadline, and
    // always asks for one row, because the native side refuses by itself an
    // export that would run past it.
    let stagingMs = Number.POSITIVE_INFINITY;
    let fresh = roomFiles;
    if (carriedOnly) {
      stagingMs = 0;
      fresh = 0;
    } else if (isBounded) {
      const left = budget.deadlineMs - Date.now();
      stagingMs = left - INIT_ROUND_TRIP_MS >= stageTiming.photoMs ? left - INIT_ROUND_TRIP_MS : left;
      fresh = Math.min(roomFiles, Math.max(1, Math.floor(stagingMs / stageTiming.photoMs)));
    }
    let requested = Math.min(carriedOver + fresh, BATCH_MAX / 2);
    if (budget.maxFiles !== undefined) requested = Math.min(requested, Math.max(0, Math.floor(budget.maxFiles)));
    if (requested <= 0) return out;
    // Anything that has used up its tries stops hiding in `pending`: it
    // becomes a visible failure the user can retry from the Failed screen.
    const retired = await retireExhausted(workspaceId, MAX_BACKUP_ATTEMPTS);
    if (retired > 0) out.retired = (out.retired ?? 0) + retired;
    // Older binaries report no video slot (undefined): never full, as before.
    const videoSlotFull = (usage.bigFiles ?? 0) >= VIDEO_SLOT_MAX_FILES || (usage.bigBytes ?? 0) >= VIDEO_SLOT_MAX_BYTES;
    // Rows the in-process engine is uploading right now are still `pending` in
    // the ledger. Listing past them and leaving them out is what keeps one
    // photo from going out on both paths at once.
    const uploading = backupLocalIdsInStore(workspaceId);
    const asked = requested + uploading.size;
    // Only in a window: a run with the app open queues as it always did.
    const resting = isBounded && budget.inWindow === true && (await chainRestsUntil(workspaceId, hardEndMs));
    const fetched = resting ? [] : await listPlannable(workspaceId, asked, MAX_BACKUP_ATTEMPTS, {
      excludeVideos: videoSlotFull,
      // An original that is not on the device needs a download first, which
      // a short window cannot wait for.
      ...(allowNetwork ? {} : { excludeNeedsDownload: true }),
    });
    const free = uploading.size > 0 ? fetched.filter((r) => !uploading.has(r.local_id)) : fetched;
    const listed = uploading.size > 0 ? free.slice(0, requested) : free;
    // Videos cost more than the photo figure the count was sized with: in a
    // bounded window the list is cut where the expected exports overrun the
    // time left. Rows with a staged copy cost nothing and always fit.
    let rows = listed;
    if (carriedOnly) {
      rows = listed.filter((r) => r.staged_path);
    } else if (isBounded) {
      let spent = 0;
      let cut = listed.length;
      for (let i = 0; i < listed.length; i += 1) {
        spent += expectedStageMs(listed[i]);
        if (spent > stagingMs && i > 0) { cut = i; break; }
      }
      rows = listed.slice(0, cut);
    }
    const mine = await claim(rows.map((r) => r.local_id));
    if (mine.size < rows.length) rows = rows.filter((r) => mine.has(r.local_id));
    const rowByKey = new Map(rows.map((r) => [r.local_id, r]));

    const staged: StagedFile[] = [];
    /** Ledger key -> the plannable row it came from (a pair staged alongside
     * its still shares the still's row until it has one of its own). */
    const rowFor = new Map<string, LedgerRow>();
    /** Rows this call actually asked the native side to stage. */
    let attempted = 0;
    /** Staged copies written onto pending rows for the next window. */
    let carried = 0;
    let timingChanged = false;
    let exportedMs = 0;
    const noteExports = (files: StagedFile[]): void => {
      exportedMs += files.reduce((n, f) => n + exportMs(f), 0);
      if (learnsTiming && noteStageTimes(files)) timingChanged = true;
    };

    /**
     * Which probed stills got no answer this time. `budget` and `nospace` say
     * the staging directory or the device was full, not that the still has no
     * motion half - marking those `pair_checked` lost the pair for good, since
     * a checked still is never asked again. They stay unmarked and are probed
     * by a later batch, once there is room.
     */
    const probeInconclusive = new Set<string>();
    const noteInconclusive = (failed: StageFailure[]): void => {
      for (const f of failed) {
        if (f.reason === "budget" || f.reason === "nospace" || f.reason === "busy" || f.reason === "deadline" || f.reason === "network_required") probeInconclusive.add(f.localId);
      }
    };

    /**
     * Keeps staged copies on their pending rows for the next window instead
     * of removing them: the export is the expensive part, and the native side
     * reuses a copy that is still there at no cost. Bounded, because carried
     * bytes hold the staging budget until they are queued; the rest goes.
     */
    const keepStaged = async (files: StagedFile[]): Promise<void> => {
      const drop: string[] = [];
      for (const f of files) {
        const key = ledgerKey(f);
        if (!rowFor.has(key) || carried >= CARRY_MAX_FILES) { drop.push(f.path); continue; }
        await setStagedPath(workspaceId, key, f.path);
        keptPaths.add(f.path);
        carried += 1;
      }
      if (drop.length > 0) await remove(drop);
    };

    /**
     * Stage the paired videos of the stills just staged, in a SECOND native
     * call - `stage` keys its results by (localId, kind), so a still and its
     * video never share a request list.
     *
     * A still whose pair row already exists is not probed: that row is planned
     * on its own, like any other asset. A pair that fails to stage is not an
     * error - it just means the still is not a Live Photo - but the still is
     * marked probed either way so the next run does not ask again.
     *
     * Runs AFTER the first init-batch slice, so the stills themselves are
     * queued before any time is spent on their motion halves; a half missed
     * here is picked up by a later batch through `pair_checked`.
     */
    const stagePairedVideos = async (justStaged: StagedFile[], into: StagedFile[]): Promise<boolean> => {
      const stills = justStaged.filter((f) => f.kind === "original" && f.mime.startsWith("image/"));
      if (stills.length === 0) return false;
      const existing = await getAssetsBulk(workspaceId, stills.map((f) => livePhotoLedgerId(f.localId)));
      const probe = stills.filter((f) => !existing.has(livePhotoLedgerId(f.localId)));
      if (probe.length === 0) return false;
      const res = await stageAssets(native, probe.map((f) => ({ localId: f.localId, kind: "pairedVideo" as const })), stageOptions);
      noteExports(res.staged);
      for (const f of res.staged) {
        stagedPaths.add(f.path);
        const still = rowByKey.get(f.localId);
        if (!still) continue;
        const pairedId = livePhotoLedgerId(f.localId);
        await upsertAsset({
          workspace_id: workspaceId, local_id: pairedId, filename: f.filename,
          size: f.size, created_at: still.created_at,
        });
        if (!(await claim([pairedId])).has(pairedId)) { await remove([f.path]); continue; }
        rowFor.set(pairedId, still);
        into.push(f);
      }
      if (res.failed.some((f) => f.reason === "nospace")) holdForNospace(usageBytes);
      noteInconclusive(res.failed);
      for (const f of probe) if (!probeInconclusive.has(f.localId)) await markPairChecked(workspaceId, f.localId);
      return haltsStaging(res.failed);
    };

    /**
     * Live Photo backfill for stills that are already backed up.
     *
     * An `uploaded` row is invisible to `listPlannable`, which returns pending
     * rows only, so a still uploaded before pairing existed (or by the
     * in-process path, which probes on its own schedule) would never be asked
     * whether it has a motion half - and that half would be lost for good. The
     * in-process runner has had this pass since pairing shipped; the
     * background transport never did.
     *
     * Bounded per call: a relaunch window is seconds long, and each probe is a
     * native call plus, for a real Live Photo, an export and an upload. The
     * rest is picked up by the next batch, since only probed stills are marked.
     *
     * Whatever this stages goes through the same cap, dedup, init-batch and
     * enqueue path as everything else in the batch.
     */
    const backfillLivePhotoPairs = async (stagingHalted: boolean, into: StagedFile[]): Promise<void> => {
      if (stagingHalted || !timeLeft() || useUploadBlock.getState().reason) return;
      // Only as many stills as the staging directory still has room for: a
      // probe that comes back `budget` is no answer, and asking for it just
      // burns the native call.
      const room = roomFiles - staged.length - into.length;
      if (room <= 0) return;
      const stills = await listUploadedUnpaired(workspaceId, Math.min(LIVE_PHOTO_BACKFILL_PER_RUN, room));
      if (stills.length === 0) return;
      // A pair row that already exists is planned on its own like any other
      // asset; staging it here as well would upload the video twice.
      const existing = await getAssetsBulk(workspaceId, stills.map((r) => livePhotoLedgerId(r.local_id)));
      const probe = stills.filter((r) => !existing.has(livePhotoLedgerId(r.local_id)));
      if (probe.length === 0) return;
      const res = await stageAssets(native, probe.map((r) => ({ localId: r.local_id, kind: "pairedVideo" as const })), stageOptions);
      noteExports(res.staged);
      const stillById = new Map(probe.map((r) => [r.local_id, r]));
      for (const f of res.staged) {
        stagedPaths.add(f.path);
        const still = stillById.get(f.localId);
        if (!still) continue;
        const pairedId = livePhotoLedgerId(f.localId);
        // The pair takes its still's capture date, so it lands in the same
        // month folder, beside the photo it belongs to.
        await upsertAsset({
          workspace_id: workspaceId, local_id: pairedId, filename: f.filename,
          size: f.size, created_at: still.created_at,
        });
        if (!(await claim([pairedId])).has(pairedId)) { await remove([f.path]); continue; }
        rowFor.set(pairedId, still);
        into.push(f);
      }
      if (res.failed.some((f) => f.reason === "nospace")) holdForNospace(usageBytes);
      // Marked whether or not a pair turned up: a still that is not a Live
      // Photo must not be probed again on every run for the rest of time.
      // Unless the probe itself never got an answer (see `noteInconclusive`).
      noteInconclusive(res.failed);
      for (const r of probe) if (!probeInconclusive.has(r.local_id)) await markPairChecked(workspaceId, r.local_id);
    };

    /** Set when staging stopped because the directory or the device is full. */
    let halted = false;
    for (let i = 0; i < rows.length; i += STAGE_CHUNK) {
      if (useUploadBlock.getState().reason || budget.signal?.aborted) break;
      const chunk = rows.slice(i, i + STAGE_CHUNK);
      // The native side refuses an export that would overrun the deadline; a
      // later chunk whose first file already would is not worth the call. The
      // first one always goes: a figure that has grown too large must not
      // keep a window from staging anything. An older binary refuses nothing,
      // so there the check stands for every chunk.
      if (isBounded && (i > 0 || !supportsStageOptions(native)) && expectedStageMs(chunk[0]) > 0 && Date.now() + expectedStageMs(chunk[0]) > budget.deadlineMs) break;
      attempted += chunk.length;
      const res = await stageAssets(native, chunk.map(stageRequestFor), stageOptions);
      noteExports(res.staged);
      const needDownload: string[] = [];
      for (const f of res.failed) {
        const key = ledgerKey(f);
        if (f.reason === "empty") {
          await setStatus(workspaceId, key, "error", { lastError: t("backup.error.thisFileIsEmptyOnThisDevice"), incAttempts: true });
        } else if (f.reason === "nospace") {
          holdForNospace(usageBytes);
        } else if (f.reason === "unreadable") {
          // Stays PENDING (an iCloud original that would not download this
          // time may well download the next), but the try is charged: with
          // `listPlannable` ordering by attempts, the row falls behind the
          // untried ones instead of taking a slot in every batch, and a
          // permanently unreadable asset retires at MAX_BACKUP_ATTEMPTS
          // rather than blocking the queue for good.
          await bumpAttempts(workspaceId, key, t("backup.error.couldNotReadThisItemFromTheLibrary"), "unreadable");
        } else if (f.reason === "network_required") {
          // Not on the device: a bounded window leaves it for a run that can
          // wait for the download. Nothing about the file is wrong.
          needDownload.push(key);
        }
        // `budget` and `nospace` are the staging directory or the device
        // filling up, not a problem with the asset: it is planned again,
        // unchanged, by the next batch. `deadline` is the window running
        // out, the same. `busy` is the video slot being full (a big video
        // still uploading): the row waits, uncharged, and the photos behind
        // it carry on.
        if (f.reason === "empty" || f.reason === "unreadable") out.unreadable += 1;
      }
      if (needDownload.length > 0) await setNeedsDownload(workspaceId, needDownload, true);
      const downloaded: string[] = [];
      for (const f of res.staged) {
        stagedPaths.add(f.path);
        const row = rowByKey.get(ledgerKey(f));
        if (!row) continue;
        rowFor.set(ledgerKey(f), row);
        staged.push(f);
        if (row.needs_download) downloaded.push(row.local_id);
      }
      // A run allowed to download did wait for it: the flag comes off.
      if (downloaded.length > 0) await setNeedsDownload(workspaceId, downloaded, false);
      // Out of staging room or device space: staging more (a paired video
      // included) can only fail, so stop and send what is in hand.
      if (haltsStaging(res.failed)) { halted = true; break; }
      // The native side has started refusing for time: no later chunk fits.
      if (res.failed.some((f) => f.reason === "deadline")) break;
    }
    // "Nothing left to plan" only holds if every row that came back was
    // actually attempted: rows left behind by the deadline are plannable now.
    out.exhausted = !carriedOnly && attempted === listed.length && fetched.length < asked && free.length === listed.length;
    out.planned = attempted;

    /**
     * Fingerprint, dedup, open sessions and hand the jobs to iOS for a set of
     * staged files. Returns false when the window or the server stopped it
     * part-way: whatever was not queued is kept on its pending rows (or
     * removed, past the carry cap), and the caller plans no more this window.
     */
    const dispatch = async (files: StagedFile[]): Promise<boolean> => {
      // Size cap and single-shot split now that sizes are known.
      const candidates: StagedFile[] = [];
      const toDiscard: string[] = [];
      for (const f of files) {
        const key = ledgerKey(f);
        const row = rowFor.get(key);
        // Staged for something this batch is not planning (it cannot happen
        // from the calls above, but a staged copy nobody owns must never be
        // left holding container bytes).
        if (!row) { toDiscard.push(f.path); continue; }
        if (settings.filters.maxBytes != null && f.size > settings.filters.maxBytes) {
          // `size` on every branch that ends a row's life without queueing
          // it: the seeded row carries 0 (a scan cannot know byte counts),
          // and pendingTotals and reclaim.ts both sum this column.
          await setStatus(workspaceId, key, "skipped_large", { lastError: t("backup.label.largerThanYourMaxBytesByteLimit", { maxBytes: localDigits(settings.filters.maxBytes) }), size: f.size });
          out.skippedLarge += 1; toDiscard.push(f.path); continue;
        }
        if (f.size > MAX_BACKGROUND_SINGLE_SHOT) {
          // Handed back staged: the caller uploads it from `path` and owns
          // both the ledger row and the staged copy from here on.
          out.large.push({ localId: key, path: f.path, size: f.size, filename: f.filename, mime: f.mime, createdAt: row.created_at });
          continue;
        }
        candidates.push(f);
      }
      if (toDiscard.length > 0) await remove(toDiscard);
      if (candidates.length === 0) return true;

      // Fingerprint + server dedup, exactly as the in-process path does. The
      // check is never skipped: the server does not dedup at completion, so
      // a file queued unchecked can become a second copy. When the window
      // closes before the server answers, the staged copies stay on their
      // rows and the next window asks again at no staging cost.
      const fps = new Map<string, string>();
      for (const f of candidates) {
        if (signal?.aborted) break;
        try { fps.set(ledgerKey(f), await computeFingerprint(f.path, f.size)); } catch { /* unfingerprinted: uploads anyway */ }
      }
      const fpList = Array.from(new Set(fps.values()));
      let existing: Record<string, string>;
      try {
        existing = fpList.length > 0 ? await bounded(signal, () => checkFingerprints(workspaceId, fpList, signal ? { signal } : {})) : {};
      } catch {
        out.exhausted = false;
        await keepStaged(candidates);
        return false;
      }
      const entries: InitBatchEntry[] = [];
      const byRef = new Map<string, StagedFile>();
      const deduped: string[] = [];
      for (const f of candidates) {
        const key = ledgerKey(f);
        const fp = fps.get(key);
        if (fp && existing[fp]) {
          await setStatus(workspaceId, key, "uploaded", { remoteFileId: existing[fp], fingerprint: fp, size: f.size });
          out.deduped += 1; deduped.push(f.path); continue;
        }
        // The pair shares its still's capture date, so it resolves to the
        // same month folder and the two land side by side.
        const folderId = await resolveBackupFolder(workspaceId, rowFor.get(key)!.created_at);
        entries.push({
          client_ref: key,
          file_name: f.filename,
          file_size: f.size,
          mime_type: f.kind === "pairedVideo" ? "video/quicktime" : f.mime,
          folder_id: folderId,
        });
        byRef.set(key, f);
      }
      if (deduped.length > 0) await remove(deduped);
      if (entries.length === 0) return true;

      const filesOf = (ens: InitBatchEntry[]): StagedFile[] => ens.map((en) => byRef.get(en.client_ref)!);
      for (let i = 0; i < entries.length; i += BATCH_MAX) {
        // The first slice always goes out for what is staged: that is what
        // the window was for. Later slices are their own round trips and
        // stop at the deadline; their rows keep the staged copies.
        if (i > 0 && !timeLeft()) {
          out.exhausted = false;
          await keepStaged(filesOf(entries.slice(i)));
          return false;
        }
        const slice = entries.slice(i, i + BATCH_MAX);
        let opened: Awaited<ReturnType<typeof initBatch>>;
        try {
          opened = await bounded(signal, () => (signal ? initBatch(workspaceId, slice, { signal }) : initBatch(workspaceId, slice)));
          // Answered: whatever it said, the endpoint is reachable.
          initFailures.delete(workspaceId);
        } catch (e) {
          if (e instanceof DirectUnavailableError) {
            // Not a failure of these assets: this workspace cannot use the
            // direct transport at all. Hand the outcome back rather than
            // throwing, so the orchestrator's loop simply stops and falls
            // back to the in-process runner - which means giving up every
            // staged copy this call still owns, `large` included (the caller
            // never gets to act on it).
            unavailableWorkspaces.set(workspaceId, Date.now() + UNAVAILABLE_AFTER_DIRECT_MS);
            await remove([...filesOf(entries.slice(i)).map((f) => f.path), ...out.large.map((l) => l.path)]);
            // `out.queued` is 0 in practice: the verdict is workspace-wide,
            // so it lands on the first slice. Anything an earlier slice
            // really did queue stays counted rather than being reported as
            // never having happened.
            out.large = [];
            return false;
          }
          if (e instanceof WritesPausedError || isWritesPaused(e)) {
            // The server is holding writes and said for how long: the
            // workspace waits that long. No strike, no attempt, and the
            // staged copies are kept for when it reopens.
            workspaceHolds.set(workspaceId, Date.now() + writesPausedRetryAfterS(e) * 1000);
            out.exhausted = true;
            await keepStaged(filesOf(entries.slice(i)));
            return false;
          }
          if (signal?.aborted) {
            // The window closed first. Nothing is known about the answer, so
            // the rows stay pending with their copies; the next window asks
            // again. A session the server did open meanwhile is swept there.
            out.exhausted = false;
            await keepStaged(filesOf(entries.slice(i)));
            return false;
          }
          if (isInitBatchOutage(e)) {
            const now = Date.now();
            const prior = initFailures.get(workspaceId);
            const strikes = (prior && now - prior.at < STRIKE_DECAY_MS ? prior.strikes : 0) + 1;
            initFailures.set(workspaceId, { strikes, at: now });
            // Three in a row: stop staging batches nothing can open and let
            // the orchestrator's in-process uploader carry this workspace for
            // the next hour.
            if (strikes >= INIT_OUTAGE_STRIKES) unavailableWorkspaces.set(workspaceId, now + UNAVAILABLE_AFTER_OUTAGE_MS);
          } else {
            // A real answer, just an unwelcome one: not an outage.
            initFailures.delete(workspaceId);
          }
          // The exports are kept on their rows either way: the endpoint
          // being down says nothing about the files, and re-exporting them
          // next time is the expensive part.
          await keepStaged(filesOf(entries.slice(i)));
          throw e;
        }
        const answered = new Set<string>();
        const discard: string[] = [];
        for (const r of opened.refused) {
          const f = byRef.get(r.client_ref);
          if (!f) continue;
          answered.add(r.client_ref);
          const key = ledgerKey(f);
          const o = classifyOutcome({ source: "init", code: r.code ?? null, message: r.error, retryAfterS: r.retry_after_s ?? null });
          if (o.verdict === "wait") {
            // "Not now", not "no": the row waits with its reason and is not
            // charged. A codeless refusal is a fault of ours.
            await requeueToPending(workspaceId, key, r.error, waitOptions(o));
          } else {
            await setStatus(workspaceId, key, "error", { lastError: r.error, errorCode: o.reason, incAttempts: true, size: f.size });
            if (o.verdict === "fatal" && isFatalUploadError(r.error, r.code)) useUploadBlock.getState().setReason(r.error);
          }
          discard.push(f.path);
        }
        const jobs: Job[] = [];
        for (const u of opened.uploads) {
          const f = byRef.get(u.client_ref);
          if (!f) continue;
          answered.add(u.client_ref);
          jobs.push({ jobId: u.session_id, path: f.path, url: u.url, headers: u.headers });
        }
        // Neither opened nor refused: the row stays pending for the next
        // batch, so its staged copy goes rather than sitting there until the
        // app is deleted.
        for (const en of slice) if (!answered.has(en.client_ref)) discard.push(byRef.get(en.client_ref)!.path);
        if (discard.length > 0) await remove(discard);
        if (jobs.length === 0) continue;

        // Ledger BEFORE enqueue: a job can finish and be drained the instant
        // it is handed over, and a result with no `queued` row is ignored for
        // good. A row queued for a job that was never enqueued is the
        // recoverable direction - `cancelQueuedJobs` sweeps it back to
        // pending.
        const lost: string[] = [];
        for (const u of opened.uploads) {
          const f = byRef.get(u.client_ref);
          if (!f) continue;
          const key = ledgerKey(f);
          const ours = await markQueued(workspaceId, key, {
            sessionId: u.session_id, jobId: u.session_id, stagedPath: f.path,
            fingerprint: fps.get(key) ?? null, size: f.size, expiresAt: u.expires_at ?? null,
            contentType: u.headers?.["Content-Type"] ?? null,
          });
          if (ours === false) {
            // The app was suspended for longer than its lease, and somebody
            // else has the row by now. The session is left to run out.
            const at = jobs.findIndex((j) => j.jobId === u.session_id);
            if (at >= 0) jobs.splice(at, 1);
            lost.push(f.path);
            continue;
          }
          queuedPaths.add(f.path);
          keptPaths.delete(f.path);
          out.queued += 1;
        }
        // A run the user started with "use mobile data this time" carries
        // that into the jobs it queues, or a manual tap on cellular queued
        // videos that then sat waiting for Wi-Fi.
        if (lost.length > 0) await remove(lost);
        if (jobs.length > 0) await native.enqueue(jobs, allowsCellular());
      }
      return true;
    };

    // What is staged goes out first, whatever the clock says: the stills are
    // what the window was spent on. Only then, with time left, are their
    // motion halves and the backfill looked at; those are picked up by a
    // later batch otherwise.
    let stopped = false;
    if (staged.length > 0) stopped = !(await dispatch(staged));
    if (!stopped && !halted && timeLeft() && !useUploadBlock.getState().reason) {
      const later: StagedFile[] = [];
      const pairHalt = await stagePairedVideos(staged, later);
      await backfillLivePhotoPairs(pairHalt, later);
      if (later.length > 0) await dispatch(later);
    }
    out.stagingMs = Math.round(exportedMs);
    if (timingChanged) saveStageTiming();
    return out;
  } catch (e) {
    // The outcome never reaches the caller, so nothing else will ever look at
    // the staged copies this call was holding - `large` included. Copies kept
    // on pending rows are the exception: their rows name them.
    out.large = [];
    const orphans = [...stagedPaths].filter((p) => !queuedPaths.has(p) && !removedPaths.has(p) && !keptPaths.has(p));
    if (orphans.length > 0) {
      try { await native.removeStaged(orphans); } catch { /* best effort: the throw below is the real news */ }
    }
    throw e;
  } finally {
    if (abortTimer) clearTimeout(abortTimer);
    budget.signal?.removeEventListener("abort", closeEarly);
    // Large files are the caller's from here, and so are their leases.
    for (const l of out.large) leased.delete(l.localId);
    await releaseForApp(workspaceId, [...leased]);
  }
}

/**
 * Everything iOS has finished since the last call: register the successes,
 * return the failures to pending, delete every staged copy that is no longer
 * needed. Safe to call at any time (the read is idempotent until the results
 * are acknowledged, complete-direct is idempotent), so it runs on launch, on
 * foreground, on every job event and from the background task.
 *
 * The finished-job buffer is the source of truth, not the `onJobFinished`
 * event: events are not buffered while the app is dead, the buffer is.
 *
 * Concurrent callers are queued behind one another (see `settleChain`), so a
 * manual run settling mid-flight cannot read into a wake-up's settle.
 */
export function settleFinishedJobs(): Promise<{ uploaded: number; requeued: number }> {
  const next = settleChain.then(runSettle, runSettle);
  // The chain must survive a rejection, or every later settle is dropped.
  settleChain = next.catch(() => {});
  return next;
}

async function runSettle(): Promise<{ uploaded: number; requeued: number }> {
  const out = { uploaded: 0, requeued: 0 };
  const native = backgroundUploadNative();
  if (!native) return out;
  const now = Date.now();
  // Read, not drained: the rows are acknowledged at the end, once the ledger
  // has them, so a process that dies in between sees them again.
  const { results, removed } = await readFinishedJobs(native);
  if (results.length === 0 && awaitingObject.size === 0) return out;

  // A job id IS its session id (see `queueNextBatch`), so one lookup answers
  // both the drained results and the sessions still awaiting their object.
  const rows = await getByJobIds(Array.from(new Set([...results.map((r) => r.jobId), ...awaitingObject.keys()])));
  const rowByJob = new Map(rows.map((r) => [r.job_id as string, r]));
  const toComplete: LedgerRow[] = [];
  const inBatch = new Set<string>();
  const failed: { row: LedgerRow; error: string; httpStatus: number | null }[] = [];

  for (const r of results) {
    const row = rowByJob.get(r.jobId);
    // No row (the ledger was purged on sign-out) or no longer queued (JS
    // cancelled the job, or already settled it, while iOS was finishing it):
    // there is nothing this result may still change.
    if (!row || row.status !== "queued") continue;
    if (!r.ok) {
      // Stored after all, and waiting to be registered: asked about below.
      if (row.session_id && awaitingObject.has(row.session_id)) continue;
      // An `invalid job:` error arrives here too - a bad URL or header set is
      // a failure like any other, and the retry re-opens a fresh session.
      failed.push({ row, error: r.error ?? t("backup.label.httpHttpStatus", { httpStatus: String(r.httpStatus ?? 0) }), httpStatus: r.httpStatus ?? null });
      continue;
    }
    const sessionId = row.session_id;
    if (!sessionId || inBatch.has(sessionId)) continue;
    // Read before and not registered yet: the server named a time to ask again.
    if ((awaitingObject.get(sessionId)?.notBefore ?? 0) > now) continue;
    inBatch.add(sessionId);
    toComplete.push(row);
  }
  for (const [sessionId, state] of [...awaitingObject.entries()]) {
    const row = rowByJob.get(sessionId);
    if (!row || row.status !== "queued") { awaitingObject.delete(sessionId); continue; }
    if (inBatch.has(sessionId)) continue;
    // The server asked for a pause on this one (`busy` with a time).
    if (state.notBefore > now) continue;
    inBatch.add(sessionId);
    toComplete.push(row);
  }

  const toRemove: string[] = [];
  /** A session the API did not account for this time: ask again next settle,
   * or give up on it once it has had enough ANSWERED tries. A call that never
   * reached the server is not one of them, or a night without a network
   * would retire the upload. */
  const keepAwaiting = async (row: LedgerRow, answered: boolean, notBefore = 0): Promise<void> => {
    const sessionId = row.session_id as string;
    const prior = awaitingObject.get(sessionId) ?? { asks: 0, notBefore: 0 };
    const asks = answered ? prior.asks + 1 : prior.asks;
    if (asks < AWAITING_MAX_ASKS) { awaitingObject.set(sessionId, { asks, notBefore }); return; }
    // The object never turned up. Upload it again rather than leaving the
    // asset queued against a session nothing will ever register.
    awaitingObject.delete(sessionId);
    // Charged, unlike Stop and a relaunch sweep: a 2xx PUT whose object never
    // turns up is a captive portal, a proxy or a bucket mismatch, and without
    // a charge the asset re-uploads its full bytes forever with nothing shown.
    await requeueToPending(row.workspace_id, row.local_id, t("backup.error.objectNeverRegistered"));
    if (row.staged_path) toRemove.push(row.staged_path);
    out.requeued += 1;
  };

  for (let i = 0; i < toComplete.length; i += BATCH_MAX) {
    // Chunked here rather than inside `completeDirect`: a throw part-way
    // through its own chunking would lose the earlier chunks' answers.
    const slice = toComplete.slice(i, i + BATCH_MAX);
    const bySession = new Map(slice.map((row) => [row.session_id as string, row]));
    let answer: Awaited<ReturnType<typeof completeDirect>>;
    try {
      answer = await completeDirect(slice.map(completionOf));
    } catch {
      // The results are already in hand, so remember these sessions rather
      // than stranding finished uploads. One failing chunk must not cost the
      // other chunks their ledger writes. Not an ask: nothing answered.
      for (const row of slice) await keepAwaiting(row, false);
      continue;
    }
    const answered = new Set<string>();
    /** Sessions the server asked us to leave alone for a while. */
    const holds = new Map<string, number>();
    for (const c of answer.completed) {
      const row = bySession.get(c.session_id);
      if (!row) continue;
      answered.add(c.session_id);
      awaitingObject.delete(c.session_id);
      await markStored(row, c.file_id, toRemove);
      out.uploaded += 1;
    }
    for (const r of answer.refused) {
      const row = bySession.get(r.session_id);
      if (!row) continue;
      const o = classifyOutcome({ source: "complete", code: r.code, message: r.error, retryAfterS: r.retry_after_s ?? null });
      // The object is not there yet: iOS said done, R2 may still be settling.
      // Left out of `answered` so the sweep below keeps asking.
      //
      // `busy` is the same shape of answer for a different reason: the
      // workspace's storage balance lost a race and no limit said no, so the
      // server left the object in R2 and the session pending on purpose.
      // Re-queueing would throw away bytes that are already uploaded; asking
      // again finishes the entry without sending one - after the time it
      // asked for, when it named one.
      if (r.code === "not_uploaded" || r.code === "busy") {
        if (o.holdMs) holds.set(r.session_id, now + o.holdMs);
        continue;
      }
      answered.add(r.session_id);
      awaitingObject.delete(r.session_id);
      // A session that is gone (`not_found`, `not_pending`) says nothing
      // about the file: the row is opened again, uncharged. Anything else
      // the server said about the upload costs the try.
      if (o.verdict === "wait") await requeueToPending(row.workspace_id, row.local_id, r.error, waitOptions(o, now));
      else await requeueToPending(row.workspace_id, row.local_id, r.error);
      if (row.staged_path) toRemove.push(row.staged_path);
      out.requeued += 1;
    }
    // `not_uploaded`, `busy`, and anything the answer simply did not mention.
    for (const row of slice) {
      const sid = row.session_id as string;
      if (!answered.has(sid)) await keepAwaiting(row, true, holds.get(sid) ?? 0);
    }
  }

  // A failed upload may have arrived all the same: the answer was lost on the
  // way back, or a later try met a link that had run out by then. The server
  // finishes such a file by itself, so it is asked before anything is sent
  // again - or the photo would be stored twice.
  const verdicts = await askWhetherStored(failed.map((f) => f.row));
  for (const { row, error, httpStatus } of failed) {
    const jobId = row.job_id as string;
    const stored = verdicts.get(jobId) ?? NOT_STORED;
    if (stored.is === "unknown") { unansweredFailures.add(jobId); continue; }
    unansweredFailures.delete(jobId);
    if (stored.is === "stored") {
      awaitingObject.delete(row.session_id as string);
      await markStored(row, stored.fileId, toRemove);
      out.uploaded += 1;
      continue;
    }
    if (stored.is === "later") {
      awaitingObject.set(row.session_id as string, { asks: awaitingObject.get(row.session_id as string)?.asks ?? 0, notBefore: stored.notBefore });
      continue;
    }
    if (row.session_id) awaitingObject.delete(row.session_id);
    // What the PUT answered decides whether the row pays for it: an expired
    // link, a timeout, a lost task or a storage 5xx are the transport's, and
    // the row goes back to pending with the reason and no charge.
    const o = classifyOutcome({ source: "put", httpStatus, message: error });
    if (o.verdict === "wait") await requeueToPending(row.workspace_id, row.local_id, error, waitOptions(o, now));
    else await requeueToPending(row.workspace_id, row.local_id, error);
    if (row.staged_path) toRemove.push(row.staged_path);
    out.requeued += 1;
  }
  if (toRemove.length > 0) await native.removeStaged(toRemove);
  // Recorded: the native side may forget them now. Rows nothing could use (no
  // queued row behind them) are acknowledged too, or they come back forever.
  // An upload the API has not registered yet is NOT recorded anywhere but in
  // this process: it stays with the native side, which hands it out again, so
  // a process that dies here does not send bytes that are already stored.
  if (!removed) await ackFinishedJobs(native, results.map((r) => r.jobId).filter((id) => !awaitingObject.has(id) && !unansweredFailures.has(id)));
  return out;
}

/**
 * Every workspace whose ledger may hold rows of ours.
 *
 * Read from the LEDGER, not from the settings: a workspace taken out of the
 * destination list still has whatever it had queued, and deriving this from
 * the settings left those rows queued forever and their staged copies holding
 * the staging budget with nothing left to sweep them. The active workspace is
 * unioned in because it is the destination when the list is empty, and it may
 * have no rows yet.
 */
async function ledgerWorkspaces(): Promise<string[]> {
  const activeId = useWorkspaceStore.getState().activeId;
  const known = await distinctWorkspaceIds().catch(() => [] as string[]);
  return Array.from(new Set(activeId ? [...known, activeId] : known));
}

/** What a stored upload tells the server about its photo. */
const completionOf = (row: LedgerRow): Parameters<typeof completeDirect>[0][number] => ({
  session_id: row.session_id as string, fingerprint: row.fingerprint ?? null,
  source_created_at: row.created_at, source_modified_at: row.created_at,
});

/** Confirms sessions the server says it has finished. Session -> file id, for
 * those it answered; a call that failed leaves its sessions out. */
async function confirmFinished(rows: LedgerRow[]): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (let i = 0; i < rows.length; i += BATCH_MAX) {
    try {
      const answer = await completeDirect(rows.slice(i, i + BATCH_MAX).map(completionOf));
      for (const c of answer.completed) files.set(c.session_id, c.file_id);
    } catch {
      // The refusal names the file as well, and that is enough to end the row.
    }
  }
  return files;
}

/**
 * What the server says about an upload the phone lost track of. `stored`: the
 * file is there. `later`: the object is, and registering it has to wait.
 * `absent`: nothing arrived, so sending it again is safe. `unknown`: the server
 * could not be asked.
 */
type StoredVerdict = { is: "stored"; fileId: string } | { is: "later"; notBefore: number } | { is: "absent" } | { is: "unknown" };
const NOT_STORED: StoredVerdict = { is: "absent" };

/** Asks the server about the sessions behind these rows, by job id. Asking also
 * finishes an upload whose object did arrive. Never rejects. */
async function askWhetherStored(rows: LedgerRow[]): Promise<Map<string, StoredVerdict>> {
  const verdicts = new Map<string, StoredVerdict>();
  const withSession = rows.filter((r) => r.session_id);
  const jobOf = new Map(withSession.map((r) => [r.session_id as string, r.job_id as string]));
  for (let i = 0; i < withSession.length; i += BATCH_MAX) {
    const slice = withSession.slice(i, i + BATCH_MAX);
    try {
      const answer = await completeDirect(slice.map(completionOf));
      const now = Date.now();
      for (const c of answer.completed) {
        const jobId = jobOf.get(c.session_id);
        if (jobId) verdicts.set(jobId, { is: "stored", fileId: c.file_id });
      }
      for (const r of answer.refused) {
        const jobId = jobOf.get(r.session_id);
        if (!jobId || (r.code !== "busy" && !isCompletedElsewhere(r.code))) continue;
        const o = classifyOutcome({ source: "complete", code: r.code, message: r.error, retryAfterS: r.retry_after_s ?? null });
        verdicts.set(jobId, { is: "later", notBefore: o.holdMs ? now + o.holdMs : 0 });
      }
    } catch (e) {
      // A refusal of the call itself will be the same next time; waiting on it
      // would leave the rows queued for good.
      const refused = e instanceof ApiError && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);
      if (!refused) for (const r of slice) verdicts.set(r.job_id as string, { is: "unknown" });
    }
  }
  return verdicts;
}

/** Ends a row whose file the server has. */
async function markStored(row: LedgerRow, fileId: string, toRemove: string[]): Promise<void> {
  await setStatus(row.workspace_id, row.local_id, "uploaded", { remoteFileId: fileId });
  queueDeleteAfterBackup(row.local_id);
  if (row.staged_path) toRemove.push(row.staged_path);
}

/** A queued row whose upload link runs out before iOS is likely to get to it. */
function linkExpired(row: LedgerRow, now: number): boolean {
  return typeof row.expires_at === "number" && row.expires_at > 0 && row.expires_at * 1000 <= now + EXPIRY_MARGIN_MS;
}

/**
 * Queued rows whose presigned link has run out while iOS still holds the job
 * (deferred for days under Low Power Mode, say). The PUT would answer 403.
 * Asks the server for new links; where it gives one, the job is cancelled
 * and enqueued again under the same id with the new link - cancelled FIRST,
 * because the id is the session id and a stale task finishing later would be
 * read as the new job's answer. Where it gives none (or has no such route),
 * the row goes back to pending uncharged, to be opened again.
 *
 * A session the server has finished by itself is refused as `completed`: the
 * file is stored and its row is uploaded, after one complete-direct that gives
 * the server what only the phone knows (the fingerprint and the photo's dates).
 *
 * Returns how many rows went back to pending.
 */
async function refreshExpiredLinks(native: NonNullable<ReturnType<typeof backgroundUploadNative>>, rows: LedgerRow[], toRemove: string[]): Promise<number> {
  if (rows.length === 0) return 0;
  const now = Date.now();
  const bySession = new Map(rows.filter((r) => r.session_id).map((r) => [r.session_id as string, r]));
  let fresh = new Map<string, { url: string; headers: Record<string, string>; expires_at: number }>();
  /** Session -> the server's refusal, which says whether to open it again or ask later. */
  const refusedBy = new Map<string, { code?: string; error?: string; file_id?: string }>();
  if (resignDisabledUntil <= now && bySession.size > 0) {
    try {
      const res = await resignDirect([...bySession.keys()]);
      fresh = new Map(res.uploads.map((u) => [u.session_id, { url: u.url, headers: u.headers, expires_at: u.expires_at }]));
      for (const r of res.refused) refusedBy.set(r.session_id, r);
    } catch (e) {
      // No route on this server: stop asking for a day. Anything else (no
      // network, a 5xx) leaves the rows for the next reconcile.
      if (e instanceof ApiError && e.status === 404) resignDisabledUntil = now + RESIGN_DISABLED_MS;
      else return 0;
    }
  }
  const settings = useBackupSettings.getState().settings;
  const allowsCellular = !settings.wifiOnly || usePacing.getState().policyOverride.wifi;
  const confirmed = await confirmFinished(rows.filter((r) => r.session_id && isCompletedElsewhere(refusedBy.get(r.session_id)?.code)));
  let requeued = 0;
  for (const row of rows) {
    const jobId = row.job_id as string;
    await native.cancel([jobId]);
    const link = row.session_id ? fresh.get(row.session_id) : undefined;
    if (link && row.staged_path) {
      const ours = await markQueued(row.workspace_id, row.local_id, {
        sessionId: row.session_id as string, jobId, stagedPath: row.staged_path,
        fingerprint: row.fingerprint ?? null, size: row.size, expiresAt: link.expires_at,
        contentType: row.content_type ?? null,
      });
      if (ours === false) {
        toRemove.push(row.staged_path);
        continue;
      }
      // The type is not part of the signature, so the new link comes without
      // it; left out, the object would be stored without a type.
      const headers = { ...(row.content_type ? { "Content-Type": row.content_type } : {}), ...link.headers };
      await native.enqueue([{ jobId, path: row.staged_path, url: link.url, headers }], allowsCellular);
      continue;
    }
    // A refusal names the next step (open the session again, or ask later);
    // without one, the link simply ran out.
    const refusal = row.session_id ? refusedBy.get(row.session_id) : undefined;
    if (refusal && isCompletedElsewhere(refusal.code)) {
      const fileId = confirmed.get(row.session_id as string) ?? refusal.file_id;
      if (fileId) {
        await markStored(row, fileId, toRemove);
      } else {
        // Without the file's id the row is left for the next settle, whose
        // complete-direct answers a finished session with it.
        awaitingObject.set(row.session_id as string, { asks: 0, notBefore: 0 });
      }
      continue;
    }
    const o = refusal
      ? classifyOutcome({ source: "resign", code: refusal.code ?? null, message: refusal.error ?? null, error: refusal })
      : classifyOutcome({ source: "put", httpStatus: 403, message: t("backup.label.httpHttpStatus", { httpStatus: "403" }) });
    await requeueToPending(row.workspace_id, row.local_id, refusal?.error ?? t("backup.label.httpHttpStatus", { httpStatus: "403" }), waitOptions(o, now));
    if (row.staged_path) toRemove.push(row.staged_path);
    requeued += 1;
  }
  return requeued;
}

/**
 * Rows left `queued` against a job that no longer exists on the native side:
 * the process was force-quit between `markQueued` and `enqueue`, the device
 * rebooted, or a native reconcile surfaced the result before this process
 * existed. Nothing will ever finish them and nothing will ever drain them, so
 * without this they sit queued until the app is deleted - invisible to the
 * planner, which only ever looks at `pending`.
 *
 * The server is asked first whether the file arrived: a result can be lost
 * along with its job, and sending the photo again would store it twice.
 *
 * Also the place where a queued job whose link has expired is re-signed or
 * re-opened (see `refreshExpiredLinks`).
 *
 * MUST run after `settleFinishedJobs`, whose read is what turns a finished
 * job into an `uploaded` row. A session that finished but is still waiting for
 * the API to register its object is deliberately left alone: its job is gone
 * from `pending()` too, and requeuing it would upload the same asset twice.
 *
 * Returns how many rows it returned to pending.
 */
export async function reconcileQueuedRows(): Promise<number> {
  const native = backgroundUploadNative();
  if (!native) return 0; // Android: nothing ever queued a native job
  const workspaces = await ledgerWorkspaces();
  if (workspaces.length === 0) return 0;
  const toRemove: string[] = [];
  let requeued = 0;
  const now = Date.now();
  for (const workspaceId of workspaces) {
    // A batch being planned RIGHT NOW holds rows that are marked queued but
    // not yet enqueued (the ledger write comes first, deliberately). They are
    // not lost jobs, they are seconds from being handed over - sweeping them
    // here would delete the staged copies out from under the enqueue.
    if (inFlight.has(workspaceId)) continue;
    // Both snapshots are taken per workspace and INSIDE the guard, one on each
    // side of the listing, and a job in either counts as live. The listing is
    // an await, and a whole batch can start and finish inside it: a job
    // enqueued during it is in the second snapshot, and one drained during it
    // is still in the first. Judging on a single snapshot would requeue a live
    // job (and delete the copy iOS is uploading) in one direction, or an
    // already-uploaded row in the other.
    const before = (await native.pending()).map((j) => j.jobId);
    // The ledger is per workspace, so each one is asked in turn.
    const rows = await listByStatus(workspaceId, ["queued"], STAGING_MAX_FILES * 2);
    // A batch that started while the listing was out may still be between its
    // markQueued and its enqueue: its rows are in `rows`, and no snapshot can
    // show a job that has not been handed over yet.
    if (inFlight.has(workspaceId)) continue;
    const after = await native.pending();
    const live = new Set([...before, ...after.map((j) => j.jobId)]);
    // Finished, only not acknowledged: there is no upload left to re-sign.
    const finished = new Set(after.filter((j) => j.state === "done" || j.state === "failed").map((j) => j.jobId));
    const expired: LedgerRow[] = [];
    const lost: LedgerRow[] = [];
    for (const r of rows) {
      if (r.job_id && live.has(r.job_id)) {
        if (!finished.has(r.job_id) && linkExpired(r, now)) expired.push(r);
        continue; // iOS still holds it
      }
      if (r.session_id && awaitingObject.has(r.session_id)) continue; // finished, waiting on the API
      lost.push(r);
    }
    // The job is gone, and its result with it: the file may be stored already.
    const verdicts = await askWhetherStored(lost);
    for (const r of lost) {
      const stored = (r.job_id ? verdicts.get(r.job_id) : undefined) ?? NOT_STORED;
      if (stored.is === "unknown") continue; // asked again by the next reconcile
      if (stored.is === "stored") { await markStored(r, stored.fileId, toRemove); continue; }
      if (stored.is === "later") { awaitingObject.set(r.session_id as string, { asks: 0, notBefore: stored.notBefore }); continue; }
      await requeueToPending(r.workspace_id, r.local_id, t("backup.error.jobMissingAfterRelaunch"), { charge: false, reason: "job_missing", code: "job_missing" });
      if (r.staged_path) toRemove.push(r.staged_path);
      requeued += 1;
    }
    requeued += await refreshExpiredLinks(native, expired, toRemove);
  }
  if (toRemove.length > 0) await native.removeStaged(toRemove);
  return requeued;
}

/**
 * Deletes staged copies no ledger row and no native job owns any more.
 *
 * `reconcileQueuedRows` heals the ROWS; this heals the FILES, which the rows
 * cannot always name: a batch killed between staging and `markQueued`, a
 * ledger purged on sign-out, a workspace whose rows were dropped. Every one of
 * those leaves bytes in the staging directory that nothing will ever remove,
 * and the staging budget is what stops the next batch being planned at all.
 *
 * A pending row that carries a staged copy from an earlier window names it,
 * and the copy is kept: the next plan queues it at no staging cost.
 *
 * MUST run after `reconcileQueuedRows`, which is what turns a row whose job is
 * gone back into `pending` (and removes its staged copy itself).
 */
export async function sweepStagedOrphans(): Promise<void> {
  const native = backgroundUploadNative();
  // Optional on the native side: an OTA JS update can land on an older binary.
  if (!native?.sweepStaging) return;
  // A batch being planned right now is holding staged copies that have no
  // queued row yet - it is between `stage` and `markQueued`, which is exactly
  // what this sweep cannot tell apart from an abandoned file. Sweeping then
  // would delete the files out from under its own init-batch call.
  if (inFlight.size > 0) return;
  const keep = new Set<string>(heldLargePaths);
  for (const workspaceId of await ledgerWorkspaces()) {
    for (const r of await listByStatus(workspaceId, ["queued"], STAGING_MAX_FILES * 2)) {
      if (r.staged_path) keep.add(r.staged_path);
    }
    for (const p of await listPendingStagedPaths(workspaceId)) keep.add(p);
  }
  await native.sweepStaging([...keep]);
}

/**
 * Sign-out: nothing of this account may keep uploading. Cancels every job iOS
 * still holds and deletes the staged copies behind them, and the copies
 * pending rows were carrying for the next window.
 *
 * Runs BEFORE the ledger is cleared AND before the workspace/settings reset,
 * because the staged paths are only knowable from the rows, and which
 * workspaces to ask is only knowable from the settings. The rows themselves
 * are not touched: `clearLedger` comes later and takes the lot.
 */
export async function clearBackgroundUploads(): Promise<void> {
  const native = backgroundUploadNative();
  if (!native) return;
  // Sessions this process was still asking the API about belong to the
  // account that just left.
  awaitingObject.clear();
  unansweredFailures.clear();
  const paths = new Set<string>();
  const jobIds = (await native.pending()).map((j) => j.jobId);
  if (jobIds.length > 0) {
    await native.cancel(jobIds);
    for (const r of await getByJobIds(jobIds)) if (r.staged_path) paths.add(r.staged_path);
  }
  // A row whose job has already been drained is holding a staged copy too, and
  // iOS no longer knows anything about it - the ledger is the only record.
  for (const workspaceId of await ledgerWorkspaces()) {
    for (const r of await listByStatus(workspaceId, ["queued"], STAGING_MAX_FILES * 2)) {
      if (r.staged_path) paths.add(r.staged_path);
    }
    for (const p of await listPendingStagedPaths(workspaceId)) paths.add(p);
  }
  if (paths.size > 0) await native.removeStaged([...paths]);
}

/**
 * Stop this workspace's in-flight jobs (the user pressed stop): cancel them on
 * iOS, return their assets to pending and drop the staged
 * copies - the ones queued jobs hold and the ones pending rows were carrying.
 * A result that arrives for one of them anyway is ignored by
 * `settleFinishedJobs`, since the row is no longer queued. A job that had
 * already ended is settled instead.
 *
 * Driven from the LEDGER, not from `pending()`: a row whose job has already
 * been drained (or was never enqueued) is queued just as much as one iOS still
 * holds, and leaving it behind would strand the asset for good.
 */
export async function cancelQueuedJobs(workspaceId: string): Promise<void> {
  const native = backgroundUploadNative();
  if (!native) return;
  const mine = await listByStatus(workspaceId, ["queued"], STAGING_MAX_FILES * 2);
  const carried = await listPendingStagedPaths(workspaceId);
  if (mine.length === 0 && carried.length === 0) return;
  const over: LedgerRow[] = [];
  if (mine.length > 0) {
    const jobs = await native.pending();
    const live = new Set(jobs.filter((j) => j.state === "queued" || j.state === "running").map((j) => j.jobId));
    const finished = new Set(jobs.filter((j) => j.state === "done" || j.state === "failed").map((j) => j.jobId));
    const cancelIds = mine.map((r) => r.job_id).filter((id): id is string => !!id && live.has(id));
    if (cancelIds.length > 0) await native.cancel(cancelIds);
    for (const r of mine) {
      // Over already: Stop has nothing to stop, and its bytes may be with us.
      // The settle below finds out; sending it again unasked would store it twice.
      if ((r.job_id && finished.has(r.job_id)) || (r.session_id && awaitingObject.has(r.session_id))) { over.push(r); continue; }
      await requeueToPending(r.workspace_id, r.local_id, t("backup.label.stopped"), { charge: false });
    }
  }
  // A carried row keeps its path; the native side re-exports when the copy
  // is gone, so a stale path costs one export, never a wrong upload.
  const kept = new Set(over.map((r) => r.staged_path));
  const paths = [...new Set([...mine.map((r) => r.staged_path).filter((p): p is string => !!p && !kept.has(p)), ...carried])];
  if (paths.length > 0) await native.removeStaged(paths);
  if (over.length > 0) await settleFinishedJobs();
}
