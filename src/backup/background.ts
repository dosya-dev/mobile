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
import {
  backgroundUploadNative, chargeWindowDoneSafe, onChargeWindow, onChargeWindowExpiring, scheduleChargeWindowSafe, scheduleRefreshSafe,
  STAGING_MAX_FILES, type BackgroundUploadNative, type ChargeWindowEvent,
} from "../../modules/dosya-background-upload";
import {
  armMediaTriggerSafe, cancelWorkerSafe, isBackupWorkerAvailable, onWorkerWindow, readNativePass, scheduleWorkerSafe, workerWindowDoneSafe,
  workerWindowRemainingMsSafe, type WorkerWindowEvent,
} from "../../modules/dosya-backup-service";
import { deleteItem, getItem, setItem } from "@/lib/keychain";
import { countUploads, isOvernightSessionActive } from "./overnight";
import { signOutHostUpload, syncHostUpload, syncHostUploadDaily, watchHostUpload } from "./hostUpload";
import { forgetWorkerLink, syncWorkerLink, watchWorkerLink, workerWindowEnded } from "./workerLink";
import { ensureI18n } from "@/lib/i18n";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { getAccessToken, onBeforeSignOut, useAuthStore } from "@/auth/authStore";
import { useUploadStore } from "@/upload/store";
import { closeBackupPumpWindow, drainPump, setBackupPumpDeadline } from "@/upload/controller";
import { useUploadBlock, hydrateUploadBlock } from "@/upload/uploadBlock";
import { usePacing } from "@/upload/pacing";
import { reportWake, type WakeReport, type WindowKind } from "./telemetry";
import { syncBackupReminders } from "./reminders";

export { runOvernightSession } from "./overnight";

export const BACKUP_TASK = "dosya-backup-scan";

/**
 * `skipped-locked`: the keychain could not be read (the phone has not been
 * unlocked since it booted), so nothing is known about the session or the
 * settings. Nothing is charged and nothing is stamped; the next wake looks
 * again. `skipped-busy`: a run was already in flight (or the overnight session
 * is open, which does this work itself), so this pass did not look at the
 * library.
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
  /** Upload from this process, not through the system's transport. */
  engine?: "in-process";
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
  const inWindow = opts.window != null && opts.engine !== "in-process" && !!backgroundUploadNative();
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
    // Between two passes of the overnight session no run is in flight, while
    // its uploads are: a run of ours would hand the same files to the system.
    if (isOvernightSessionActive()) break;
    const summary = await runBackup(workspaceId, undefined, {
      auto: true,
      // The caller's wall clock, not this run's: a wake-up window is shared by
      // every destination, and staging must stop when the window does.
      ...(opts.deadlineMs ? { deadlineMs: opts.deadlineMs } : {}),
      ...(opts.deadline ? { deadline: opts.deadline } : {}),
      ...(opts.window ? { window: opts.window } : {}),
      ...(opts.settled ? { settled: true } : {}),
      ...(hold ? { hold } : {}),
      ...(opts.engine ? { engine: opts.engine } : {}),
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
      // The next window is asked for while this one is still open.
      const armed = armBackgroundWindows();
      void whenRunIdle().then(async () => {
        await armed;
        if (relaunchHolds > 0) return;
        // Written before the window is given back: iOS may suspend the app
        // the moment it is.
        await flushWakeReport(relaunchWindow);
        if (relaunchHolds === 0) releaseRelaunchWindow();
      });
      await armed;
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

/** Writes a background window down, then brings the reminders in line with what
 * it left to do: both read the run history and the ledger. Never rejects. */
async function recordWindow(report: WakeReport): Promise<void> {
  await reportWake(report).catch(() => {});
  await syncBackupReminders();
}

/** Reports a window once, however many events it had. Never rejects. */
async function flushWakeReport(w: RelaunchWindowState | null): Promise<void> {
  const r = w?.report;
  if (!w || !r) return;
  w.report = null;
  await recordWindow({
    windowKind: r.kind, windowMs: w.remainingAtOpenMs, settled: r.settled,
    planned: r.planned, queued: r.queued, stagingMs: r.stagingMs, outcome: r.outcome,
  });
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
  listenForWindows();
  const sub = native.addListener("onJobFinished", () => {
    // A charge window open now settles and plans by itself, with downloads
    // allowed; a short top-up beside it would only get in its way.
    if (chargeRun && !chargeRun.closed()) { chargeRun.nudge(); return; }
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

/** How long the handler waits for the last ledger writes before it returns. */
const RECORD_GRACE_MS = 5_000;

/** What a slot has done so far, for its report: readable at any moment, since
 * the slot can be taken away in the middle of the work. */
interface SlotStats { settled: number | null; totals: PassTotals; outcome: string }
const newSlotStats = (): SlotStats => ({ settled: null, totals: noTotals(), outcome: "failed" });

interface Slot {
  window: RunWindow;
  /** Epoch ms: no export and no upload starts past this. */
  deadlineMs: number;
  /** The same, read live, for a slot that can close early. */
  deadline?: DeadlineRef;
  /** Epoch ms until which uploads already on their way may finish. */
  drainUntilMs?: number;
  /** Resolves when the slot is taken back before its time. */
  taken?: Promise<void>;
  engine?: "in-process";
}

/** The work of a slot the OS gave: settle, wait for a launch pass, run, and
 * let the in-process uploads finish inside it. */
async function slotPass(slot: Slot, stats: SlotStats): Promise<void> {
  const deadlineMs = (): number => slot.deadline?.deadlineMs ?? slot.deadlineMs;
  const taken = slot.taken ?? new Promise<void>(() => {});
  // First: the results of the jobs the LAST slot queued. Planning before
  // settling would read a ledger still full of rows whose uploads have
  // already finished, and would stage against a full staging directory.
  const settled = await serializeSettle(settleWithSession);
  if (settled !== null) stats.settled = (stats.settled ?? 0) + settled;
  // A cold start for this slot also runs the launch pass. Only one run
  // can be in flight, so without this wait the slot's own run could find
  // the launch pass running, return at once, and leave the rest of the
  // slot unused. A launch pass in the background has its own deadline;
  // one in the foreground is the user's, takes precedence, and may go on
  // past this slot: then the slot is over, and its queue is left alone.
  if (!(await endsBefore(launchPass, deadlineMs()))) {
    stats.outcome = "skipped-busy";
    return;
  }
  stats.outcome = await runBackupIfAllowed(undefined, {
    deadlineMs: slot.deadlineMs,
    ...(slot.deadline ? { deadline: slot.deadline } : {}),
    window: slot.window,
    totals: stats.totals,
    ...(slot.engine ? { engine: slot.engine } : {}),
    ...(settled !== null ? { settled: true } : {}),
  });
  if (stats.outcome !== "ran") return;
  // The in-process uploads finish inside the slot, not after it: the
  // host is torn down moments after this handler returns. Whatever the
  // pump has not started by the deadline goes back to the ledger,
  // uncharged, for the next wake.
  await Promise.race([drainPump(deadlineMs()), taken]);
  let dropped = dropUnstartedBackupItems();
  // Those already on their way may have a little longer.
  if (slot.drainUntilMs) await Promise.race([drainPump(slot.drainUntilMs), taken]);
  // One the pump put back in the queue after the first drop: it was asking
  // the ledger when the window closed, and nothing starts it now.
  dropped += dropUnstartedBackupItems();
  await endsBefore(whenCompletionsRecorded(), Date.now() + RECORD_GRACE_MS);
  if (dropped > 0 || Date.now() >= deadlineMs()) stats.outcome = "deadline";
  if (!hasLiveBackupUploads() && (await queuedJobCount().catch(() => 0)) === 0) {
    useBackupRun.getState().idle();
    stopBackupService();
  }
}

/** A window natively opened and natively closed: the charge and refresh
 * windows on iOS, the backup worker's on Android. */
interface NativeWindow {
  /** What the planner reads, live. */
  deadline: DeadlineRef;
  taken: Promise<void>;
  closed(): boolean;
  /** Ends it now: nothing new starts and the calls in flight are dropped. */
  close(): void;
  /** iOS finished a job while the window was open. */
  nudge(): void;
  /** Resolves at the next nudge, when the window closes, or after `ms`. */
  nextJob(ms: number): Promise<void>;
}

function nativeWindow(stagingEndMs: number, hardEndMs: number): NativeWindow {
  const abort = new AbortController();
  const deadline = { deadlineMs: stagingEndMs, hardEndMs, signal: abort.signal };
  let onTaken: () => void = () => {};
  const taken = new Promise<void>((resolve) => { onTaken = resolve; });
  // Kept when nobody is waiting: a job can finish while the pass is busy.
  let nudged = false;
  let onNudge: () => void = () => {};
  return {
    deadline,
    taken,
    closed: () => abort.signal.aborted,
    close: () => {
      if (abort.signal.aborted) return;
      deadline.deadlineMs = Math.min(deadline.deadlineMs, Date.now());
      deadline.hardEndMs = Math.min(deadline.hardEndMs, Date.now());
      abort.abort();
      closeBackupPumpWindow();
      onTaken();
    },
    nudge: () => { nudged = true; onNudge(); },
    nextJob: async (ms) => {
      if (!nudged) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          taken,
          new Promise<void>((resolve) => { onNudge = resolve; timer = setTimeout(resolve, ms); }),
        ]);
        clearTimeout(timer);
      }
      nudged = false;
    },
  };
}

/** Once a window is taken back, how long the work gets to stop and then the
 * report to be written: together inside the two seconds iOS allows. */
const WINDOW_DRAIN_MS = 1_200;
const WINDOW_REPORT_MS = 400;
/** A window ends itself this long before the native side would end it. */
const WINDOW_CLOSE_MARGIN_MS = 2_000;

/**
 * Runs `work` inside a native window and gives the window back exactly once:
 * when the work is over, or at the latest `WINDOW_DRAIN_MS` after the window
 * closed, whatever the work is still waiting for.
 */
async function holdNativeWindow(w: NativeWindow, hardEndMs: number, work: () => Promise<void>, report: (cut: boolean) => Promise<void>, done: () => void): Promise<void> {
  // setTimeout takes 32 bits; no window is that long.
  const timer = setTimeout(() => w.close(), Math.min(2_147_000_000, Math.max(0, hardEndMs - WINDOW_CLOSE_MARGIN_MS - Date.now())));
  try {
    const running = work().catch(() => {});
    const cut = await Promise.race([
      running.then(() => false),
      w.taken.then(async () => !(await endsBefore(running, Date.now() + WINDOW_DRAIN_MS))),
    ]);
    // A window that is still open has time to write everything down; one that
    // is taken back, before or during that, only the short grace.
    const reported = report(cut).catch(() => {});
    if (!w.closed()) await Promise.race([endsBefore(reported, Date.now() + RECORD_GRACE_MS), w.taken]);
    if (w.closed()) await endsBefore(reported, Date.now() + WINDOW_REPORT_MS);
  } finally {
    clearTimeout(timer);
    done();
  }
}

/** The charge or refresh window that is open, for the expiring event. */
let iosWindow: NativeWindow | null = null;
/** The open window while it is a charge window's run. */
let chargeRun: NativeWindow | null = null;

/** While iOS holds jobs, how often a charge window looks by itself (a finished
 * job wakes it at once), and how long nothing may finish before the window is
 * given back: the jobs carry on without it. */
let CHARGE_POLL_MS = 15_000;
let CHARGE_IDLE_MS = 3 * 60_000;
/** One round of each engine in a charge window. The short one fills the
 * system's queue, which is what relaunches the app once the window is over;
 * the long one is this process uploading by itself. Rounds, not one long pass,
 * so what iOS finished is registered and its queue filled again in between. */
const CHARGE_TOP_UP_MS = 60_000;
const CHARGE_PUMP_MS = 5 * 60_000;

/** Test hook. */
export function __setChargePauses(pollMs: number, idleMs: number): void {
  CHARGE_POLL_MS = pollMs;
  CHARGE_IDLE_MS = idleMs;
}

/**
 * The work of a charge window: minutes on a charger, with this process
 * running. iOS is given a batch first, then the app uploads by itself for as
 * long as the window lasts, topping the system's queue up as it runs low.
 * Until nothing is left, nothing moves, or the window closes.
 *
 * `uploaded`: files this process has finished since the window opened.
 */
async function chargePass(w: NativeWindow, slot: Slot, stats: SlotStats, uploaded: () => number): Promise<void> {
  // A run already going (or one a closed window left behind) has to end first.
  await Promise.race([whenRunIdle(), w.taken]);
  const open = (): boolean => !w.closed() && Date.now() < w.deadline.deadlineMs;
  const moved = (): number => uploaded() + (stats.settled ?? 0);
  /** Returns how many files it found to send. */
  const round = async (ms: number, engine?: "in-process"): Promise<number> => {
    const before = stats.totals.queued;
    const end = Date.now() + ms;
    // Read live: the window can close in the middle of a round.
    const deadline: DeadlineRef = {
      get deadlineMs() { return Math.min(end, w.deadline.deadlineMs); },
      get hardEndMs() { return Math.min(end + POST_STAGING_MARGIN_MS, w.deadline.hardEndMs ?? Number.POSITIVE_INFINITY); },
      signal: w.deadline.signal,
    };
    await slotPass({ ...slot, deadlineMs: deadline.deadlineMs, deadline, ...(engine ? { engine } : {}) }, stats);
    // Its own time was up, not the window's.
    if (stats.outcome === "deadline" && open()) stats.outcome = "ran";
    return stats.totals.queued - before;
  };

  await round(CHARGE_TOP_UP_MS);
  if (stats.outcome !== "ran") return;
  let seen = moved();
  let movedAt = Date.now();
  while (open()) {
    let found = await round(CHARGE_PUMP_MS, "in-process");
    if (stats.outcome === "ran" && open() && (found > 0 || moved() > seen) && (await queuedJobCount()) < STAGING_MAX_FILES / 2) {
      found += await round(CHARGE_TOP_UP_MS);
    }
    // The window did run; why it stopped going round (the network went, a
    // workspace is full) must not read as a window that did nothing.
    if (stats.outcome.startsWith("skipped")) { stats.outcome = "ran"; return; }
    if (stats.outcome !== "ran") return;
    const progress = moved() > seen;
    if (progress) { seen = moved(); movedAt = Date.now(); }
    if (progress && found > 0) continue;
    // What is left is with iOS, or would not go just now.
    do {
      if (await hasUnsettledResults().catch(() => false)) break;
      if (found === 0 && (await queuedJobCount()) === 0) return;
      if (Date.now() - movedAt >= CHARGE_IDLE_MS) return;
      await w.nextJob(CHARGE_POLL_MS);
    } while (found === 0 && open());
  }
}

async function onIosWindow(e: ChargeWindowEvent): Promise<void> {
  const openedAt = Date.now();
  const w = nativeWindow(e.deadlineMs - POST_STAGING_MARGIN_MS, e.deadlineMs);
  iosWindow = w;
  if (e.kind === "charge") chargeRun = w;
  const stats = newSlotStats();
  const finished = countUploads();
  await holdNativeWindow(
    w,
    e.deadlineMs,
    () => holdingRelaunch(async () => {
      // First, so a window that is cut short still has one coming after it.
      await armBackgroundWindows();
      await ensureI18n();
      if (e.kind === "refresh") {
        // Seconds: what finished is registered and lost rows are healed.
        stats.settled = await serializeSettle(settleWithSession);
        stats.outcome = stats.settled === null ? "skipped" : stats.settled > 0 ? "settled" : "skipped-idle";
        return;
      }
      await chargePass(w, {
        window: "charge", deadlineMs: w.deadline.deadlineMs, deadline: w.deadline, taken: w.taken,
        // Uploads on their way get what is left of the window after staging.
        drainUntilMs: e.deadlineMs - WINDOW_CLOSE_MARGIN_MS,
      }, stats, finished.count);
      // Minutes with a network: the one window a look at the photo library's
      // own uploads fits into for a user who does not open the app.
      if (!w.closed() && getAccessToken()) await Promise.race([syncHostUploadDaily(), w.taken]);
      useBackupRun.getState().setBackgroundJobs(await queuedJobCount().catch(() => 0));
    }),
    async (cut) => {
      finished.stop();
      await recordWindow({
        windowKind: e.kind, windowMs: Math.max(0, e.deadlineMs - openedAt), settled: (stats.settled ?? 0) + finished.count(),
        planned: stats.totals.planned, queued: stats.totals.queued, stagingMs: stats.totals.stagingMs,
        outcome: cut ? "deadline" : stats.outcome,
      });
    },
    () => {
      if (iosWindow === w) iosWindow = null;
      if (chargeRun === w) chargeRun = null;
      chargeWindowDoneSafe();
    },
  );
}

/** How often an open worker window looks whether it still is one: Android
 * sends no event when it stops the worker, and the JS host goes three seconds
 * later. */
const WORKER_CHECK_MS = 500;

/** Left of a worker window after the last upload starts: that upload, the
 * ledger writes and the report. */
const WORKER_WINDOW_MARGIN_MS = 30_000;

/** At the end of a worker window, how long bringing the worker's own config
 * up to date may take: it can need the server. */
const WORKER_LINK_MS = 15_000;

async function onAndroidWindow(e: WorkerWindowEvent): Promise<void> {
  const openedAt = Date.now();
  const drainUntilMs = e.deadlineMs - WINDOW_CLOSE_MARGIN_MS - RECORD_GRACE_MS;
  const nativePass = e.nativePass ? readNativePass(e) : null;
  // Off the charger the worker takes less than it is given: battery time is
  // noticed, and a second wake in the same quota period stays possible. What
  // it did before it loaded us comes out of the same minutes.
  const end = e.charging ? Number.POSITIVE_INFINITY : openedAt + Math.max(0, WORKER_BUDGET_BATTERY_MS - (nativePass?.ms ?? 0));
  const deadlineMs = Math.min(e.deadlineMs - WORKER_WINDOW_MARGIN_MS, end);
  const w = nativeWindow(deadlineMs, e.deadlineMs);
  const stats = newSlotStats();
  const finished = countUploads();
  let failed = false;
  let backupOff = false;
  // Unplugged, the Wi-Fi gone or the quota used up: the window reads -1.
  const watch = setInterval(() => { if (workerWindowRemainingMsSafe() < 0) w.close(); }, WORKER_CHECK_MS);
  await holdNativeWindow(
    w,
    e.deadlineMs,
    async () => {
      await ensureI18n();
      try {
        await endsBefore(whenRunIdle(), deadlineMs);
        await slotPass({ window: "worker", deadlineMs, deadline: w.deadline, drainUntilMs: Math.min(drainUntilMs, end + WORKER_WINDOW_MARGIN_MS), taken: w.taken }, stats);
      } catch {
        failed = true;
      }
      // The worker enqueues itself again with the constraints saved here.
      // With backup off that would go on for good.
      backupOff = (await armBackgroundWindows()) === "off";
      if (!failed && (stats.outcome === "ran" || stats.outcome === "deadline")) await workerWindowEnded();
      if (!w.closed()) await Promise.race([endsBefore(syncWorkerLink(), Date.now() + WORKER_LINK_MS), w.taken]);
    },
    async (cut) => {
      finished.stop();
      await recordWindow({
        windowKind: "worker", windowMs: Math.max(0, deadlineMs - openedAt), settled: (stats.settled ?? 0) + finished.count(),
        planned: stats.totals.planned, queued: stats.totals.queued, stagingMs: stats.totals.stagingMs,
        outcome: cut ? "deadline" : stats.outcome, source: e.source,
        ...(nativePass ? { nativePass } : {}),
      });
    },
    () => {
      clearInterval(watch);
      // Last: it ends the worker this window belongs to.
      if (backupOff) void cancelWorkerSafe();
      workerWindowDoneSafe(failed ? "retry" : "ok");
      // The next run is enqueued with the new constraints anyway; the new-photo
      // trigger that was armed before the change still has the old ones.
      if (replaceWorker) setTimeout(() => { if (replaceWorker && workerWindowRemainingMsSafe() < 0) replaceWorkerNow(); }, WORKER_REPLACE_DELAY_MS);
    },
  );
}

/** The constraints changed while the worker was running in this process. */
let replaceWorker = false;
/** By then the native side has ended the run and enqueued the next one. */
let WORKER_REPLACE_DELAY_MS = 3_000;

/** Test hook. */
export function __setWorkerReplaceDelay(ms: number): void {
  WORKER_REPLACE_DELAY_MS = ms;
}

/** Replaces the work that is enqueued with work under the current constraints.
 * With backup off, only takes it away. */
function replaceWorkerNow(): void {
  replaceWorker = false;
  void cancelWorkerSafe().then(() => armBackgroundWindows());
}

let listeningForWindows = false;

/**
 * Subscribes to the windows the native side opens. At module scope and for the
 * life of the process, signed in or not: a cold background start never mounts
 * the React tree on Android, and a window nobody answers is held until the
 * system takes it back.
 */
function listenForWindows(): void {
  if (listeningForWindows) return;
  listeningForWindows = true;
  // Before the window itself: the two can be flushed one right after the other.
  onChargeWindowExpiring(() => { if (iosWindow) iosWindow.close(); else chargeWindowDoneSafe(); });
  onChargeWindow((e) => { void onIosWindow(e).catch(() => {}); });
  onWorkerWindow((e) => { void onAndroidWindow(e).catch(() => {}); });
  // Work already enqueued keeps the constraints it was enqueued with, so a
  // change in Settings replaces it, and turning backup off (a sign-out does
  // too) takes it away. Reading the settings at launch is not a change.
  useBackupSettings.subscribe((s, prev) => {
    if (!prev.hydrated || !isBackupWorkerAvailable()) return;
    const [a, b] = [s.settings, prev.settings];
    const same = a.autoBackup === b.autoBackup && JSON.stringify(a.androidWorkerConstraints) === JSON.stringify(b.androidWorkerConstraints);
    if (same) return;
    // Cancelling would end the worker this very process is running in, so it
    // waits for the end of its window. With backup off there is nothing left
    // for it to do.
    if (a.autoBackup && workerWindowRemainingMsSafe() >= 0) { replaceWorker = true; return; }
    replaceWorkerNow();
  });
}

/** The first run of the worker after the app was used, no sooner than this. */
const WORKER_INITIAL_DELAY_MIN = 15;

/**
 * Asks the system for the next windows: the charge and refresh windows on
 * iOS, the worker and its new-photo trigger on Android. Safe to repeat; a
 * request that is pending stays as it is. Nothing is asked for while automatic
 * backup is off. Never rejects. Answers whether Android's own worker is
 * scheduled ("off": nothing was asked for; "locked": the settings could not
 * be read, so neither was anything there).
 */
async function armBackgroundWindows(): Promise<"scheduled" | "off" | "locked" | "unavailable"> {
  try {
    const ios = typeof backgroundUploadNative()?.scheduleChargeWindow === "function";
    const android = isBackupWorkerAvailable();
    if (!ios && !android) return "unavailable";
    // Settings that cannot be read yet (before the first unlock) say nothing
    // about the choice; on iOS asking keeps the next window coming.
    const read = await useBackupSettings.getState().hydrate();
    const { autoBackup, androidWorkerConstraints } = useBackupSettings.getState().settings;
    if (ios) {
      if (read !== "locked" && !autoBackup) return "off";
      await Promise.all([scheduleChargeWindowSafe(), scheduleRefreshSafe()]);
      return "unavailable";
    }
    if (read === "locked") return "locked";
    if (!autoBackup) return "off";
    const scheduled = await scheduleWorkerSafe({ ...androidWorkerConstraints, initialDelayMinutes: WORKER_INITIAL_DELAY_MIN });
    if (scheduled) {
      await armMediaTriggerSafe();
      // Two schedulers would wake the app twice for the same work.
      await retireExpoTask().catch(() => {});
    }
    return scheduled ? "scheduled" : "unavailable";
  } catch {
    return "unavailable";
  }
}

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
    const kind = Platform.OS === "android" ? "worker" : "processing";
    let budgetMs: number | null = null;
    const stats = newSlotStats();
    const finished = countUploads();
    try {
      // The OS budget for this slot, counted from when the slot started.
      // Staging exports iCloud originals, so a run with no deadline would
      // still be exporting when the task is killed.
      budgetMs = Platform.OS === "android" ? await workerBudgetMs() : IOS_PROCESSING_BUDGET_MS;
      await slotPass({ window: kind, deadlineMs: startedAt + budgetMs }, stats);
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed;
    } finally {
      finished.stop();
      // Awaited: a headless process may be gone as soon as this returns.
      await recordWindow({
        windowKind: kind, windowMs: budgetMs, settled: (stats.settled ?? 0) + finished.count(),
        planned: stats.totals.planned, queued: stats.totals.queued, stagingMs: stats.totals.stagingMs, outcome: stats.outcome,
      });
    }
  }));
}

/** Set once the shared periodic task has been taken off Android's schedule. */
const EXPO_TASK_RETIRED_KEY = "dosya.backup.expoTaskRetired";

/**
 * Takes the shared periodic task off the schedule, once per install. The
 * handler stays defined: a run that was already due still works.
 */
async function retireExpoTask(): Promise<void> {
  if (await getItem(EXPO_TASK_RETIRED_KEY)) return;
  if (await TaskManager.isTaskRegisteredAsync(BACKUP_TASK)) await BackgroundTask.unregisterTaskAsync(BACKUP_TASK);
  await setItem(EXPO_TASK_RETIRED_KEY, "1");
}

export async function registerBackupTask(): Promise<void> {
  // Android with a worker of our own: that is the scheduler, under the user's
  // constraints. Only when it would not take the work does the shared task
  // stand in for it.
  if (isBackupWorkerAvailable()) {
    const armed = await armBackgroundWindows();
    if (armed !== "unavailable") return;
    await deleteItem(EXPO_TASK_RETIRED_KEY);
  }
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
  await armBackgroundWindows();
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
    void syncHostUpload();
    void syncWorkerLink();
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
  const disposeHost = watchHostUpload();
  const disposeWorker = watchWorkerLink();
  // The token the photo library's extension uploads with can only be revoked
  // while the session is still there. Android's worker stops at the same time:
  // its session is about to end with this one.
  const offSignOut = onBeforeSignOut(async () => { await Promise.all([signOutHostUpload(), forgetWorkerLink()]); });
  const sub = AppState.addEventListener("change", (state) => {
    // Leaving the foreground with a check still running: start its service
    // now, while Android still allows it, so the run survives a locked screen.
    if (state !== "active") { flushPendingBackupService(); return; }
    // Settle first: while the app was away iOS may have finished jobs, and the
    // catch-up must plan against what is actually left.
    void settleBackgroundUploads().then(() => runBackupIfAllowed()).catch(() => {});
    void syncHostUploadDaily();
  });
  return () => {
    disposeMedia();
    disposeEvents();
    disposeHost();
    disposeWorker();
    offSignOut();
    sub.remove();
  };
}

// Define at module scope (global) - do not wait for a component to mount.
defineBackupTask();
listenForWindows();
