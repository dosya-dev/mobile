import { Platform } from "react-native";
import { getAccessToken } from "@/auth/authStore";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { drainPump, setBackupForegroundSession, setBackupPumpDeadline } from "@/upload/controller";
import { beginManualRunOverride, endManualRunSequence, getBackupHold } from "@/upload/pacing";
import { useUploadStore } from "@/upload/store";
import { useUploadBlock } from "@/upload/uploadBlock";
import { whenCompletionsRecorded } from "./completion";
import { recordBackupRun } from "./history";
import { countByStatus } from "./ledger";
import { OVERNIGHT_WINDOW_KIND } from "./ui/backgroundRun";
import { dropUnstartedBackupItems, isManuallyStopped, runBackup, whenRunIdle } from "./orchestrator";
import { syncBackupReminders } from "./reminders";
import { resolveBackupDestinations, setLastRunAt, useBackupSettings } from "./settings";

/**
 * Whether the overnight session sends small backup files on a foreground
 * URLSession instead of the background one every other upload uses.
 *
 * Off until it is measured: 500 photos each way on a charger with the screen
 * on, and the foreground session has to move at least 1.5 times as many files
 * an hour. It reaches backup items only, and only while the session runs; the
 * default in upload/putFile.ts stays as it is.
 */
export const OVERNIGHT_FOREGROUND_SESSION: boolean = false;

/** Passes in a row that may move nothing before the session gives up, and the
 * pause between them. */
const MAX_IDLE_PASSES = 3;
let IDLE_PAUSE_MS = 60_000;
/** How often a wait looks whether the Wi-Fi is back, and progress is told. */
let POLL_MS = 1_000;

/** Test hook. */
export function __setOvernightPauses(idleMs: number, pollMs: number): void {
  IDLE_PAUSE_MS = idleMs;
  POLL_MS = pollMs;
}

/** `waiting`: held for the network, or between two passes. */
export interface OvernightProgress {
  phase: "backing-up" | "waiting";
  /** Files that reached the server in this session. */
  uploaded: number;
  /** Library items the ledger still has to send, over every destination. */
  remaining: number;
}

/** `done`: nothing is left. `stopped`: the signal, or Stop. `blocked`: the
 * workspace refuses uploads. `incomplete`: files are left that would not go. */
export type OvernightOutcome = "done" | "stopped" | "blocked" | "incomplete" | "skipped-no-auth" | "skipped-no-workspace";

export interface OvernightOptions {
  onProgress?: (p: OvernightProgress) => void;
  signal?: AbortSignal;
}

/** One session at a time: a second one waits for the first to wind down. */
let last: Promise<unknown> = Promise.resolve();
let active = false;

/** Whether a session is on, between its passes as much as inside one. */
export function isOvernightSessionActive(): boolean {
  return active;
}

/**
 * Backs up in this process for as long as the screen that started it is up:
 * no deadline, originals downloaded from iCloud where they have to be, and
 * pass after pass until nothing is left. The person asked for it, so it waits
 * for no charger setting (the screen ends it when the phone is unplugged); the
 * Wi-Fi setting still holds. When the signal fires nothing new starts; a file
 * on its way finishes, and what is left stays in the ledger for a later run.
 */
export function runOvernightSession(opts: OvernightOptions = {}): Promise<OvernightOutcome> {
  const run = last.then(async () => {
    active = true;
    try { return await session(opts); } finally { active = false; }
  });
  last = run.catch(() => {});
  return run;
}

async function session({ onProgress, signal }: OvernightOptions): Promise<OvernightOutcome> {
  const ended = (): boolean => signal?.aborted === true || isManuallyStopped();
  if (ended()) return "stopped";
  if (!getAccessToken()) return "skipped-no-auth";
  await useBackupSettings.getState().hydrate();
  const destinations = resolveBackupDestinations(useWorkspaceStore.getState().activeId, useBackupSettings.getState().settings);
  if (destinations.length === 0) return "skipped-no-workspace";

  const openedAt = Date.now();
  const uploads = countUploads();
  const remaining = async (): Promise<number> => {
    let n = 0;
    for (const id of destinations) n += (await countByStatus(id)).pending;
    return n;
  };
  let phase: OvernightProgress["phase"] = "backing-up";
  let telling = false;
  const tell = async (): Promise<void> => {
    if (!onProgress || telling) return;
    telling = true;
    try { onProgress({ phase, uploaded: uploads.count(), remaining: await remaining() }); } catch { /* the figures are a nicety */ } finally { telling = false; }
  };

  // Read live by the run: when the signal fires the deadline is now, which
  // ends the scan, the large-file loop and the pump where they stand.
  const deadline = { deadlineMs: Number.POSITIVE_INFINITY, ...(signal ? { signal } : {}) };
  let wake: () => void = () => {};
  const aborted = new Promise<void>((resolve) => { wake = resolve; });
  const onAbort = (): void => {
    deadline.deadlineMs = Date.now();
    setBackupPumpDeadline(deadline.deadlineMs);
    dropUnstartedBackupItems();
    wake();
  };
  signal?.addEventListener("abort", onAbort);
  if (signal?.aborted) onAbort(); // fired during the reads above
  const timer = onProgress ? setInterval(() => { void tell(); }, POLL_MS) : null;
  /** Until `until` says so, the session ends, or `ms` have passed. */
  const pause = async (ms: number, until: () => boolean = () => false): Promise<void> => {
    phase = "waiting";
    const end = Date.now() + ms;
    while (!ended() && !until() && Date.now() < end) await Promise.race([aborted, new Promise((r) => setTimeout(r, POLL_MS))]);
    phase = "backing-up";
  };

  setBackupForegroundSession(OVERNIGHT_FOREGROUND_SESSION);
  beginManualRunOverride(false);
  try {
    let idlePasses = 0;
    while (true) {
      if (ended()) return "stopped";
      if (useUploadBlock.getState().reason) return "blocked";
      // A run someone else started has to finish first; only one can run.
      await Promise.race([aborted, whenRunIdle()]);
      const before = uploads.count();
      let moved = false;
      let looked = true;
      for (const id of destinations) {
        if (ended() || useUploadBlock.getState().reason) break;
        const s = await runBackup(id, undefined, { engine: "in-process", deadline });
        if (s.skipped) { looked = false; break; }
        if (s.deduped + s.largeUploaded > 0) moved = true;
      }
      // runBackup returns when the scan is over; its uploads go on behind it.
      await Promise.race([aborted, drainPump(Number.POSITIVE_INFINITY)]);
      if (ended()) return "stopped";
      await whenCompletionsRecorded();
      if (!looked) { await pause(POLL_MS); continue; }
      if (useUploadBlock.getState().reason) return "blocked";
      await setLastRunAt(Math.floor(Date.now() / 1000));
      if ((await remaining()) === 0) return "done";
      if (moved || uploads.count() > before) { idlePasses = 0; continue; }
      if (getBackupHold()) { await pause(Number.POSITIVE_INFINITY, () => !getBackupHold()); continue; }
      idlePasses += 1;
      if (idlePasses >= MAX_IDLE_PASSES) return "incomplete";
      await pause(IDLE_PAUSE_MS);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (signal?.aborted) {
      // What the run had in hand when the signal fired was queued after it.
      dropUnstartedBackupItems();
      // The deadline was this session's; a retry from the upload list is not.
      setBackupPumpDeadline(null);
    }
    if (timer) clearInterval(timer);
    setBackupForegroundSession(false);
    endManualRunSequence();
    await tell();
    uploads.stop();
    await record(uploads.count(), Date.now() - openedAt);
  }
}

/** What the session backed up, for the morning's count. A row of its own: the
 * runs inside it say what they queued, not what arrived. Never rejects. */
async function record(files: number, ms: number): Promise<void> {
  if (files > 0) {
    await recordBackupRun({
      workspace_name: null, uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: Math.floor(Date.now() / 1000),
      platform: Platform.OS, window_kind: OVERNIGHT_WINDOW_KIND, window_ms: ms, settled: files, outcome: "ran",
    }).catch(() => {});
  }
  await syncBackupReminders();
}

/**
 * Counts the backup files that finish uploading in this process from now on.
 * By id: a finished item is folded out of the store soon after, and one whose
 * stored size turned out wrong goes from done to error.
 */
export function countUploads(): { count: () => number; stop: () => void } {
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
