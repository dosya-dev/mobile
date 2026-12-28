import { AppState, Platform } from "react-native";
import * as TaskManager from "expo-task-manager";
import * as BackgroundTask from "expo-background-task";
import * as MediaLibrary from "expo-media-library";
import * as Battery from "expo-battery";
import { useBackupSettings, resolveBackupDestinations, setLastRunAt } from "./settings";
import { assetPasses } from "./filters";
import { readPolicyInputs, shouldRunBackup } from "./policy";
import { isAutoWorkHeld } from "@/perf/heatHold";
import {
  runBackup, isManuallyStopped, clearManualStop, whenRunIdle, dropUnstartedBackupItems,
  type DeadlineRef, type PolicyHold, type RunWindow,
} from "./orchestrator";
import { settleFinishedJobs, reconcileQueuedRows, queuedJobCount, sweepStagedOrphans, hasUnsettledResults } from "./transport/backgroundTransport";
import { whenCompletionsRecorded } from "./completion";
import { useBackupRun } from "./runState";
import { flushPendingBackupService, stopBackupService } from "./foregroundService";
import type { ScannedAsset } from "./scanner";
import { backgroundUploadNative, STAGING_MAX_FILES, type BackgroundUploadNative } from "../../modules/dosya-background-upload";
import { ensureI18n } from "@/lib/i18n";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { getAccessToken, useAuthStore } from "@/auth/authStore";
import { useUploadStore } from "@/upload/store";
import { drainPump, setBackupPumpDeadline } from "@/upload/controller";
import { useUploadBlock, hydrateUploadBlock } from "@/upload/uploadBlock";
import { usePacing } from "@/upload/pacing";
import { reportWake, type WindowKind } from "./telemetry";

export const BACKUP_TASK = "dosya-backup-scan";

/**
 * `skipped-locked`: the keychain could not be read (the phone has not been
 * unlocked since it booted), so nothing is known about the session or the
 * settings. Nothing is charged and nothing is stamped; the next wake looks
 * again. `skipped-busy`: a run was already in flight, so this pass did not
 * look at the library.
 */
export type RunOutcome =
  | "ran" | "skipped-no-auth" | "skipped-locked" | "skipped-blocked" | "skipped-user-stopped"
  | "skipped-no-workspace" | "skipped-disabled" | "skipped-policy" | "skipped-busy";

export interface RunIfAllowedOptions {
  /** Wall-clock budget for the run; background callers pass theirs. */
  deadlineMs?: number;
  /** The same budget, read live by a run that outlives its window. */
  deadline?: DeadlineRef;
  /** The bounded window the pass is inside, when it is inside one. */
  window?: RunWindow;
  /** The caller already settled the finished jobs in this window. */
  settled?: boolean;
  /** Filled in with what the pass did, for the caller's wake report. */
  totals?: PassTotals;
}

/** What a pass planned and handed over, across its destinations. */
interface PassTotals { queued: number; planned: number; stagingMs: number }
const noTotals = (): PassTotals => ({ queued: 0, planned: 0, stagingMs: 0 });

/**
 * The single decision point shared by the background task and the media-change
 * listener: run a backup only if auto-backup is on, a workspace is selected, and
 * the network/battery policy allows it.
 *
 * Inside a bounded window (the OS relaunched or woke the process) a policy
 * hold does not end the pass: Wi-Fi-only off Wi-Fi plans for later over
 * Wi-Fi, and a charger, battery or heat hold plans a bounded batch of local
 * files. Only an offline phone skips, since planning needs the API.
 */
export async function runBackupIfAllowed(
  targetedAssets?: ScannedAsset[],
  opts: RunIfAllowedOptions = {},
): Promise<RunOutcome> {
  // Every entry reads the session from the keychain, foreground or not: a
  // headless process has never hydrated, and a wake before the first unlock
  // must be told apart from a sign-out - the former is "ask again later",
  // the latter ends the chain.
  const session = await useAuthStore.getState().hydrateForBackground().catch((): "locked" => "locked");
  if (session === "locked") return "skipped-locked";
  if (session === "none" || !getAccessToken()) return "skipped-no-auth"; // signed out (or session dead) - never attempt a backup
  // Restart-safe: a persisted fatal block (e.g. storage limit) must gate even a
  // headless cold-start run, before the in-memory store has been hydrated.
  await hydrateUploadBlock();
  if (useUploadBlock.getState().reason) return "skipped-blocked"; // a fatal error (e.g. quota) paused auto-backups; a manual run clears it
  if (isManuallyStopped()) return "skipped-user-stopped"; // the user tapped Stop - nothing auto-restarts until they start again
  // Same restart-safety as the block above: a headless run has no React tree,
  // so nothing has read the persisted settings into this process yet. Skipping
  // this leaves `autoBackup` at its in-memory default of false and every
  // periodic run reports "skipped-disabled" - i.e. auto-backup never happens.
  // A store that could not be read says nothing about the choice: locked,
  // not off.
  if ((await useBackupSettings.getState().hydrate()) === "locked") return "skipped-locked";
  const settings = useBackupSettings.getState().settings;
  if (!settings.autoBackup) return "skipped-disabled";
  // The same again for the workspace: with no list of destinations saved, the
  // backup goes to the one the user is on, and only the UI reads that at
  // launch. Never over one picked in this process (see settleAndReconcile).
  const workspaces = useWorkspaceStore.getState();
  if (!workspaces.hydrated && !workspaces.activeId) {
    try { await workspaces.hydrate(); } catch { return "skipped-locked"; }
  }
  const destinations = resolveBackupDestinations(useWorkspaceStore.getState().activeId, settings);
  if (destinations.length === 0) return "skipped-no-workspace";
  // A window is the OS's few seconds with the native transport behind it;
  // the in-process engine has no such thing, so its holds end the pass.
  const inWindow = opts.window != null && !!backgroundUploadNative();
  let hold: PolicyHold | undefined;
  if (isAutoWorkHeld()) {
    if (!inWindow) return "skipped-policy"; // the next trigger picks it up
    hold = "power";
  }
  const inputs = await readPolicyInputs();
  const decision = shouldRunBackup(settings, inputs);
  if (!decision.ok) {
    if (!inWindow || decision.reason === "offline") return "skipped-policy";
    hold = decision.reason === "waiting-for-wifi" ? (hold ?? "wifi") : "power";
  }
  // The same reading seeds the live policy hold, so a headless run's first
  // batch is judged on measured state rather than the store's optimistic
  // defaults while the listeners are still warming up.
  usePacing.getState().set({ connected: inputs.connected, onWifi: inputs.onWifi, charging: inputs.charging });
  // A media-change payload names the inserted assets but NOT which album they
  // belong to. With an album filter active there is no way to tell whether an
  // asset is in scope, and guessing is how a filter silently leaks - so drop
  // the targeted shortcut and take the normal incremental scan, which goes
  // through the scanner's album loop.
  const targeted = settings.filters.albumMode === "include" ? undefined : targetedAssets;
  let ran = false;
  for (const workspaceId of destinations) {
    // Re-check the gates between destinations: a quota block or a manual Stop
    // during workspace A must not roll into workspace B.
    if (useUploadBlock.getState().reason || isManuallyStopped()) break;
    const summary = await runBackup(workspaceId, undefined, {
      auto: true,
      // The caller's wall clock, not this run's: a wake-up window is shared by
      // every destination, and staging must stop when the window does.
      ...(opts.deadlineMs ? { deadlineMs: opts.deadlineMs } : {}),
      ...(opts.deadline ? { deadline: opts.deadline } : {}),
      ...(opts.window ? { window: opts.window } : {}),
      ...(opts.settled ? { settled: true } : {}),
      ...(hold ? { hold } : {}),
      ...(targeted && targeted.length > 0 ? { targetedAssets: targeted } : {}),
    });
    if (!summary.skipped) {
      ran = true;
      if (opts.totals) {
        opts.totals.queued += summary.enqueued;
        opts.totals.planned += summary.planned ?? 0;
        opts.totals.stagingMs += summary.stagingMs ?? 0;
      }
    }
  }
  // A run already in flight answered every destination: this pass looked at
  // nothing, and must leave no trace of having done so.
  if (!ran) return "skipped-busy";
  // "Last run" (and so "Protected", see engineStatus) is any pass that ran,
  // not only one started from the button - the manual run writes it the same
  // way. Not when Stop or a block cut the pass short.
  if (!useUploadBlock.getState().reason && !isManuallyStopped()) {
    await setLastRunAt(Math.floor(Date.now() / 1000));
  }
  return "ran";
}

/**
 * Settles are chained, never run in parallel: `settleFinishedJobs` drains the
 * native result buffer, and two drains at once would split one batch of
 * results across two complete-direct calls (or hand the same session to both).
 * Every wake-up path goes through here, so the OS relaunching the app while
 * the user is also foregrounding it is one settle, then the next.
 */
let settleChain: Promise<unknown> = Promise.resolve();

function serializeSettle<T>(fn: () => Promise<T>): Promise<T> {
  const next = settleChain.then(fn, fn);
  // The chain must survive a rejection, or every later settle is dropped.
  settleChain = next.catch(() => {});
  return next;
}

/** Test hook: resolves once every settle queued so far has finished. */
export function __settleIdle(): Promise<unknown> {
  return settleChain;
}

/**
 * What every wake-up does before it plans anything: register what iOS finished
 * while this process was not running (or not looking), then return any row
 * whose job did not survive to pending.
 *
 * Never rejects - a failed settle must not stop the run that follows it.
 */
export function settleBackgroundUploads(): Promise<void> {
  return serializeSettle(settleAndReconcile).then(() => undefined);
}

/** The body of a settle. Called only from inside the chain - calling
 * `settleBackgroundUploads` from a link of the chain would wait on itself.
 * Returns how many files it registered; null when it did not get to: no
 * transport, no session, or the results could not be read. */
async function settleAndReconcile(): Promise<number | null> {
  // Android (and Expo Go): nothing was ever handed to the OS, so there is
  // nothing to settle and nothing to reconcile - and no reason to touch the
  // stores on a path that only exists for the iOS background transport.
  if (!backgroundUploadNative()) return null;
  // Same gate as runBackupIfAllowed, and for the same reason: a settle
  // registers finished uploads with the API, which a signed-out process (a
  // headless task slot after a sign-out, say) has no session for.
  if (!getAccessToken()) return null;
  const settled = await settleFinishedJobs().then((r) => r.uploaded, () => null);
  // Which workspaces have a ledger to sweep comes from the persisted settings
  // and the persisted workspace choice: a headless start has no React tree to
  // have read either.
  await useBackupSettings.getState().hydrate().catch(() => {});
  const workspaces = useWorkspaceStore.getState();
  // Only when there is nothing to lose: hydrate() overwrites activeId with
  // what is on disk, and a workspace picked moments ago may not have been
  // persisted yet.
  if (!workspaces.hydrated && !workspaces.activeId) await workspaces.hydrate().catch(() => {});
  await reconcileQueuedRows().catch(() => {});
  // After the rows are healed, not before: reconcile is what returns a row
  // whose job is gone to pending, and a staged copy is only an orphan once no
  // row and no native job names it.
  await sweepStagedOrphans().catch(() => {});
  return settled;
}

/**
 * A settle for a wake that may be the first thing this process does: the
 * session comes from the keychain first, since without a token the settle
 * would step aside and leave the finished uploads for a later window.
 */
async function settleWithSession(): Promise<number | null> {
  if (!backgroundUploadNative()) return null;
  const session = await useAuthStore.getState().hydrateForBackground().catch((): "locked" => "locked");
  return session === "ready" ? settleAndReconcile() : null;
}

/** Backup uploads the in-process engine is still working on. */
function hasLiveBackupUploads(): boolean {
  return useUploadStore.getState().items.some(
    (i) => i.id.startsWith("bk_") && (i.status === "queued" || i.status === "uploading"),
  );
}

/**
 * Lets iOS suspend the app again after a background relaunch. The native side
 * holds the relaunch open (up to 25 s) so the next batch can be queued inside
 * it; without this call it waits out the whole cap. Never throws.
 */
function releaseRelaunchWindow(): void {
  // Whatever happens natively, this window's bookkeeping is over: the next
  // event opens a new one.
  relaunchWindow = null;
  const native = backgroundUploadNative();
  if (!native?.finishRelaunch) return; // Android, Expo Go, or a binary older than this bundle
  void native.finishRelaunch().catch(() => {});
}

/**
 * Backup work in progress that a relaunch window must outlive. Every path
 * that can run inside one (a job event, the launch pass, the periodic task)
 * holds it, and the window is released only when the LAST of them ends.
 * Releasing from whichever finished first let iOS suspend the app while
 * another path was still staging: a job event whose run returned at once
 * (a run was already in flight) would close the window on that run.
 */
let relaunchHolds = 0;

async function holdingRelaunch<T>(fn: () => Promise<T>): Promise<T> {
  relaunchHolds += 1;
  try {
    return await fn();
  } finally {
    relaunchHolds -= 1;
    // And not while ANY run is in flight, whoever started it (see whenRunIdle).
    if (relaunchHolds === 0) {
      void whenRunIdle().then(async () => {
        if (relaunchHolds > 0) return;
        // Written before the window is given back: iOS may suspend the app
        // the moment it is.
        await flushWakeReport(relaunchWindow);
        if (relaunchHolds === 0) releaseRelaunchWindow();
      });
    }
  }
}

/** Room left after staging for fingerprinting, the dedup check, init-batch
 * and the enqueue itself - all of which run past the staging deadline. */
const POST_STAGING_MARGIN_MS = 8_000;

/** The budget of the iOS processing slot, counted from when it started. */
const IOS_PROCESSING_BUDGET_MS = 120_000;
/**
 * The Android worker's budget under WorkManager's 10-minute cap: charger
 * time is free, battery time is noticed (and a second wake in the same
 * quota period stays possible). The margin absorbs the settle and the drain.
 */
export const WORKER_BUDGET_CHARGING_MS = Math.round(8.5 * 60_000);
export const WORKER_BUDGET_BATTERY_MS = 4 * 60_000;

/**
 * The staging deadline the planner reads, live. One object for the life of
 * the process: a plan frozen when iOS suspended the app mid-window and
 * resumed in the next one reads the NEW window's deadline from it, instead
 * of the one it fell asleep with (which has long passed, and would have it
 * drop everything it staged).
 */
const windowDeadline: { deadlineMs: number; hardEndMs?: number } = { deadlineMs: Number.POSITIVE_INFINITY };

/** Test hook: the live deadline. */
export function __windowDeadline(): DeadlineRef {
  return windowDeadline;
}

/**
 * What this process has done in the relaunch window that is open now. A
 * window gets one settle and one plan however many job events arrive in it;
 * later events only plan again once the native queue has run low.
 */
interface RelaunchWindowState {
  /** Epoch ms the native side opened it; 0 on a binary that cannot say. */
  openedAt: number;
  /** The last `relaunchWindowRemainingMs` reading, to spot a new window on a
   * binary without `relaunchWindowOpenedAt` (the remaining time grew). */
  lastRemainingMs: number;
  /** How long the window had left when this process first saw it. */
  remainingAtOpenMs: number | null;
  settled: boolean;
  planned: boolean;
  /** What to report about it, once, when it ends. Null while nothing happened. */
  report: (PassTotals & { kind: WindowKind; settled: number; outcome: string }) | null;
}

let relaunchWindow: RelaunchWindowState | null = null;

/** Job events whose turn in the settle chain has not come yet. */
let relaunchEventsWaiting = 0;

/** Reports a window once, however many events it had. Never rejects. */
async function flushWakeReport(w: RelaunchWindowState | null): Promise<void> {
  const r = w?.report;
  if (!w || !r) return;
  w.report = null;
  await reportWake({
    windowKind: r.kind, windowMs: w.remainingAtOpenMs, settled: r.settled,
    planned: r.planned, queued: r.queued, stagingMs: r.stagingMs, outcome: r.outcome,
  }).catch(() => {});
}

/** The app is on the screen, or a tap away behind Face ID, Control Center or a call. */
function isAppInFront(): boolean {
  return AppState.currentState === "active" || AppState.currentState === "inactive";
}

/**
 * The window the caller is in, opening the bookkeeping for a new one when the
 * native side says so (a new `relaunchWindowOpenedAt`, or more time left than
 * before). Without a native window (Android, an older binary, no relaunch in
 * progress) every call is its own window with `fallbackMs` of budget, which is
 * what every wake did before windows had an identity.
 */
async function currentRelaunchWindow(native: BackgroundUploadNative | null, fallbackMs: number): Promise<RelaunchWindowState> {
  let openedAt = 0;
  let remaining = -1;
  if (native) {
    if (typeof native.relaunchWindowOpenedAt === "function") {
      openedAt = await native.relaunchWindowOpenedAt().then((v) => (Number.isFinite(v) && v > 0 ? v : 0), () => 0);
    }
    if (typeof native.relaunchWindowRemainingMs === "function") {
      remaining = await native.relaunchWindowRemainingMs().catch(() => -1);
    }
  }
  const w = relaunchWindow;
  const fresh = !w || (openedAt > 0 ? openedAt !== w.openedAt : remaining < 0 || remaining > w.lastRemainingMs);
  if (fresh) {
    // One that ended without its release (iOS suspended the app in it).
    void flushWakeReport(w);
    // The window was counted from when iOS relaunched the app, so JS boot
    // and the settle have already spent part of it. Outside a window (or on
    // an older binary that cannot say), `fallbackMs` from now.
    windowDeadline.deadlineMs = remaining < 0
      ? Date.now() + fallbackMs
      : Date.now() + Math.max(0, remaining - POST_STAGING_MARGIN_MS);
    // The planner abandons its calls shortly before the window really closes.
    if (remaining < 0) delete windowDeadline.hardEndMs;
    else windowDeadline.hardEndMs = Date.now() + remaining;
    relaunchWindow = { openedAt, lastRemainingMs: remaining, remainingAtOpenMs: remaining < 0 ? null : remaining, settled: false, planned: false, report: null };
  } else {
    w.lastRemainingMs = remaining;
  }
  return relaunchWindow!;
}

/**
 * One wake inside a relaunch window. The first settles and plans. While more
 * events wait behind it the next ones do nothing; the last one settles again
 * if iOS has finished more jobs since the first read, and plans again if the
 * native queue has run under half its bound. Called from inside the settle
 * chain.
 *
 * iOS also reports a finished job while the app is on the screen. There is no
 * window then: a plain bounded top-up, under the same policy as any other
 * foreground pass, and nothing to report as background work.
 */
async function relaunchWindowPass(kind: Extract<WindowKind, "relaunch" | "launch">, fallbackMs: number): Promise<void> {
  const native = backgroundUploadNative();
  const w = await currentRelaunchWindow(native, fallbackMs);
  const hasWindow = w.remainingAtOpenMs !== null;
  const inWindow = !!native && (hasWindow || !isAppInFront());
  const last = relaunchEventsWaiting === 0;
  let settled = 0;
  if (!w.settled || (last && (await hasUnsettledResults().catch(() => false)))) {
    const n = await settleWithSession();
    // Not done (locked, signed out, unreadable): the next wake tries again.
    if (n !== null) { w.settled = true; settled = n; }
  }
  const plan = !w.planned || (last && (await queuedJobCount().catch(() => 0)) < STAGING_MAX_FILES / 2);
  const totals = noTotals();
  let outcome: RunOutcome | "failed" | null = null;
  // Noted however the pass ends: a run that threw is the wake most worth
  // knowing about.
  const note = (): void => {
    if (!inWindow || (outcome === null && settled === 0)) return;
    const r = (w.report ??= { ...noTotals(), kind: hasWindow ? "relaunch" : kind, settled: 0, outcome: "" });
    r.settled += settled;
    r.queued += totals.queued;
    r.planned += totals.planned;
    r.stagingMs += totals.stagingMs;
    if (outcome === "ran" || !r.outcome) r.outcome = outcome ?? "ran";
  };
  try {
    if (!plan) return;
    w.planned = true;
    outcome = "failed";
    outcome = await runBackupIfAllowed(undefined, {
      deadlineMs: windowDeadline.deadlineMs,
      deadline: windowDeadline,
      totals,
      // The window only means something with the native transport; the
      // in-process engine runs the plain bounded pass.
      ...(inWindow ? { window: "relaunch" as const } : {}),
      ...(w.settled ? { settled: true } : {}),
    });
    if (outcome !== "ran") return;
    if (!inWindow) {
      // The deadline bounded this pass's staging, not the user's queue.
      setBackupPumpDeadline(null);
    } else if (hasLiveBackupUploads()) {
      // A destination the transport cannot serve went to the in-process
      // pump, and those uploads stop with the process. What has not started
      // by the deadline goes back to the ledger, uncharged.
      await drainPump(windowDeadline.deadlineMs);
      dropUnstartedBackupItems();
    }
  } finally {
    note();
  }
}

/**
 * iOS relaunches the app for a few seconds when background uploads finish.
 * Record what finished, queue the next batch inside that window, and take the
 * run-state card down once nothing is queued.
 *
 * The event payload is never read: events are not buffered while the app is
 * dead (the drained result buffer is), and a result can arrive for a job that
 * was already cancelled. The event is a wake-up, nothing more.
 */
export function startBackgroundUploadEvents(): () => void {
  const native = backgroundUploadNative();
  if (!native) return () => {}; // Android / Expo Go: no background transport at all
  const sub = native.addListener("onJobFinished", () => {
    // Held from the moment the event arrives, not when its turn in the settle
    // chain comes, so a queued link keeps the window open too.
    relaunchEventsWaiting += 1;
    void holdingRelaunch(() => serializeSettle(async () => {
      relaunchEventsWaiting -= 1;
      // A short budget: the relaunch window is seconds, and staging that
      // overruns it is killed mid-export.
      await relaunchWindowPass("relaunch", 20_000);
      // The card comes down only when nothing is left ANYWHERE: an in-process
      // run (a manual backup, or a workspace the transport cannot serve) keeps
      // its own items in the upload store, and taking its card down would
      // leave a live run with no UI.
      const remaining = await queuedJobCount();
      useBackupRun.getState().setBackgroundJobs(remaining);
      if (remaining === 0 && !hasLiveBackupUploads()) useBackupRun.getState().idle();
    })).catch(() => {});
  });
  return () => sub.remove();
}

/** The Android worker's budget for this wake, from the charger state. */
async function workerBudgetMs(): Promise<number> {
  let state: Battery.BatteryState = Battery.BatteryState.UNKNOWN;
  try { state = await Battery.getBatteryStateAsync(); } catch { /* unknown reads as battery */ }
  const charging = state === Battery.BatteryState.CHARGING || state === Battery.BatteryState.FULL;
  return charging ? WORKER_BUDGET_CHARGING_MS : WORKER_BUDGET_BATTERY_MS;
}

/** Whether `work` ended before the deadline. */
async function endsBefore(work: Promise<unknown>, deadlineMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadlineMs - Date.now())); });
  try {
    return await Promise.race([work.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Counts the backup files that finish uploading in this process from now on.
 * By id: a finished item is folded out of the store soon after, and one whose
 * stored size turned out wrong goes from done to error. */
function countFinishedUploads(): { count: () => number; stop: () => void } {
  const before = new Set(useUploadStore.getState().items.filter((i) => i.status === "done").map((i) => i.id));
  const done = new Set<string>();
  const stop = useUploadStore.subscribe((s) => {
    for (const i of s.items) {
      if (!i.id.startsWith("bk_") || before.has(i.id)) continue;
      if (i.status === "done" && i.fileId) done.add(i.id);
      else done.delete(i.id);
    }
  });
  return { count: () => done.size, stop };
}

/** How long the handler waits for the last ledger writes before it returns. */
const RECORD_GRACE_MS = 5_000;

let taskDefined = false;

// Register the task handler. Idempotent: safe to call more than once. Invoked at
// module load (below) so the OS can run the handler after a cold start, before
// React mounts - per Expo TaskManager guidance for headless execution.
export function defineBackupTask(): void {
  if (taskDefined) return;
  taskDefined = true;
  TaskManager.defineTask(BACKUP_TASK, () => holdingRelaunch(async () => {
    // Headless: no React tree has booted the language, and the run may post a
    // local notification. Never rejects.
    await ensureI18n();
    const startedAt = Date.now();
    const kind: WindowKind = Platform.OS === "android" ? "worker" : "processing";
    let budgetMs: number | null = null;
    let settled: number | null = null;
    const totals = noTotals();
    const finished = countFinishedUploads();
    let outcome = "failed";
    try {
      // The OS budget for this slot, counted from when the slot started.
      // Staging exports iCloud originals, so a run with no deadline would
      // still be exporting when the task is killed.
      budgetMs = Platform.OS === "android" ? await workerBudgetMs() : IOS_PROCESSING_BUDGET_MS;
      const deadlineMs = startedAt + budgetMs;
      // First: the results of the jobs the LAST slot queued. Planning before
      // settling would read a ledger still full of rows whose uploads have
      // already finished, and would stage against a full staging directory.
      settled = await serializeSettle(settleWithSession);
      // A cold start for this slot also runs the launch pass. Only one run
      // can be in flight, so without this wait the slot's own run could find
      // the launch pass running, return at once, and leave the rest of the
      // slot unused. A launch pass in the background has its own deadline;
      // one in the foreground is the user's, takes precedence, and may go on
      // past this slot: then the slot is over, and its queue is left alone.
      if (!(await endsBefore(launchPass, deadlineMs))) {
        outcome = "skipped-busy";
        return BackgroundTask.BackgroundTaskResult.Success;
      }
      outcome = await runBackupIfAllowed(undefined, { deadlineMs, window: kind, totals, ...(settled !== null ? { settled: true } : {}) });
      if (outcome === "ran") {
        // The in-process uploads finish inside the slot, not after it: the
        // host is torn down moments after this handler returns. Whatever the
        // pump has not started by the deadline goes back to the ledger,
        // uncharged, for the next wake.
        await drainPump(deadlineMs);
        const dropped = dropUnstartedBackupItems();
        await endsBefore(whenCompletionsRecorded(), Date.now() + RECORD_GRACE_MS);
        if (dropped > 0 || Date.now() >= deadlineMs) outcome = "deadline";
        if (!hasLiveBackupUploads() && (await queuedJobCount().catch(() => 0)) === 0) {
          useBackupRun.getState().idle();
          stopBackupService();
        }
      }
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    } finally {
      finished.stop();
      // Awaited: a headless process may be gone as soon as this returns.
      await reportWake({
        windowKind: kind, windowMs: budgetMs, settled: (settled ?? 0) + finished.count(),
        planned: totals.planned, queued: totals.queued, stagingMs: totals.stagingMs, outcome,
      }).catch(() => {});
    }
  }));
}

export async function registerBackupTask(): Promise<void> {
  // minimumInterval is in minutes for expo-background-task; the OS decides the
  // actual cadence (Android WorkManager / iOS BGTaskScheduler). 15 is
  // WorkManager's floor for a periodic job - asking for less is silently
  // rounded up, and asking for more just delays the catch-up for a user who
  // left the app closed. Runs are cheap when there is nothing new: the ledger
  // makes an idle scan a no-op.
  await BackgroundTask.registerTaskAsync(BACKUP_TASK, { minimumInterval: 15 });
}

export async function unregisterBackupTask(): Promise<void> {
  await BackgroundTask.unregisterTaskAsync(BACKUP_TASK);
}

let debounce: ReturnType<typeof setTimeout> | null = null;
let pendingInserted: ScannedAsset[] | null = null;
let insertedUnknown = false;

function mapInsertedAssets(assets: MediaLibrary.Asset[] | undefined): ScannedAsset[] | null {
  if (!assets || assets.length === 0) return null;
  // This is the THIRD place assets enter the pipeline (after the full scan and
  // the incremental scan) and the only one that never touches the scanner, so
  // the filters have to be applied here by hand or a brand-new photo bypasses
  // every one of them.
  const filters = useBackupSettings.getState().settings.filters;
  return assets
    .filter((a) => a.mediaType === MediaLibrary.MediaType.photo || a.mediaType === MediaLibrary.MediaType.video)
    .map((a) => ({
      id: a.id,
      filename: a.filename,
      createdAt: Math.floor((a.creationTime ?? 0) / 1000),
      modifiedAt: Math.floor((a.modificationTime ?? 0) / 1000),
      mediaType: a.mediaType === MediaLibrary.MediaType.video ? "video" as const : "photo" as const,
    }))
    .filter((a) => assetPasses(a, filters));
}

/**
 * Live capture: while the app is active, re-run a gated backup shortly after the
 * media library changes (new photo/video). Debounced so a burst of inserts
 * triggers a single run. On Android the event payload is `{}`; on iOS it carries
 * incremental asset lists - either way we just re-run the gated orchestrator.
 */
export function startMediaChangeListener(delayMs = 2000): () => void {
  const sub = MediaLibrary.addListener((event) => {
    // iOS names exactly what was inserted - accumulate the burst so the run
    // processes just those assets with NO library scan. Any event without a
    // payload (Android, or iOS "changes too large") poisons the burst back to
    // a normal incremental run.
    const mapped = mapInsertedAssets((event as { insertedAssets?: MediaLibrary.Asset[] }).insertedAssets);
    if (mapped === null) insertedUnknown = true;
    else pendingInserted = [...(pendingInserted ?? []), ...mapped];
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      const targeted = !insertedUnknown && pendingInserted && pendingInserted.length > 0 ? pendingInserted : undefined;
      pendingInserted = null;
      insertedUnknown = false;
      // A thrown run is the run's business (it idles itself); here it must
      // not surface as an unhandled rejection from a timer.
      void runBackupIfAllowed(targeted).catch(() => {});
    }, delayMs);
  });
  return () => {
    if (debounce) { clearTimeout(debounce); debounce = null; }
    pendingInserted = null;
    insertedUnknown = false;
    sub.remove();
  };
}

/**
 * A pass the user or a new session asked for: automatic backup turned on, or
 * a sign-in / launch. None of the auto triggers fire for those (no new photo,
 * no return to the foreground), so without this nothing ran until a tap.
 *
 * A new session or an explicit opt-in also ends any "the user said stop":
 * the sign-out purge calls stopBackup(), and that in-memory latch otherwise
 * outlives the next sign-in. Every other gate in runBackupIfAllowed applies.
 */
export async function runOptInBackup(): Promise<RunOutcome> {
  clearManualStop();
  // Plan against what is actually left: iOS may have finished jobs meanwhile.
  await settleBackgroundUploads();
  return runBackupIfAllowed();
}

/**
 * The pass a signed-in launch runs: `runOptInBackup`, plus what a launch into
 * the BACKGROUND needs.
 *
 * iOS relaunches a closed app when its background uploads finish. On that
 * cold start the `onJobFinished` events fire before any listener exists, so
 * this pass is the only thing that queues the next batch - and it has to fit
 * inside the relaunch window, which the native side holds open only until
 * `releaseRelaunchWindow` (or its 25 s cap). Hence a staging deadline short
 * enough to leave room for JS boot and the session restore that came first.
 */
export function runLaunchBackup(): Promise<void> {
  const pass = holdingRelaunch(launchBackupPass);
  launchPass = pass;
  return pass;
}

/** The launch pass while it runs (never rejects). The periodic task waits on
 * it; see defineBackupTask. */
let launchPass: Promise<void> = Promise.resolve();

async function launchBackupPass(): Promise<void> {
  // "background" only: "inactive" is a foreground app behind Face ID, Control
  // Center or a call, which keeps the open-ended catch-up.
  const inBackground = AppState.currentState === "background";
  try {
    clearManualStop();
    if (inBackground) {
      // A cold relaunch IS the window: the same one settle and one plan a job
      // event gets, so an event that arrives while this pass runs coalesces
      // instead of settling and planning a second time.
      await serializeSettle(() => relaunchWindowPass("launch", 15_000));
      return;
    }
    await settleBackgroundUploads();
    await runBackupIfAllowed();
  } catch {
    // The next trigger plans again.
  }
}

/**
 * Every in-app auto-backup trigger, for the whole signed-in session.
 *
 * Previously the media-library listener was started by the Backup TAB's focus
 * effect, so a new photo was only ever picked up while the user happened to be
 * looking at that one screen. Auto-backup is a background promise, not a
 * feature of a screen - this belongs at the root.
 *
 * Three triggers:
 * - media library changed -> a debounced gated run (new photo/video)
 * - app returned to the foreground -> a settle, then a catch-up run,
 *   reconciling anything the OS did not give us a periodic slot for while we
 *   were closed
 * - a background upload finished -> a settle and a short top-up inside the
 *   window iOS relaunched us for (iOS only; a no-op without the native module)
 *
 * Both funnel through runBackupIfAllowed, so every gate (signed in, auto-backup
 * on, not manually stopped, policy) still applies. Returns a dispose function.
 */
export function startAutoBackupTriggers(): () => void {
  const disposeMedia = startMediaChangeListener();
  const disposeEvents = startBackgroundUploadEvents();
  const sub = AppState.addEventListener("change", (state) => {
    // Leaving the foreground with a check still running: start its service
    // now, while Android still allows it, so the run survives a locked screen.
    if (state !== "active") { flushPendingBackupService(); return; }
    // Settle first: while the app was away iOS may have finished jobs, and the
    // catch-up must plan against what is actually left.
    void settleBackgroundUploads().then(() => runBackupIfAllowed()).catch(() => {});
  });
  return () => {
    disposeMedia();
    disposeEvents();
    sub.remove();
  };
}

// Define at module scope (global) - do not wait for a component to mount.
defineBackupTask();
