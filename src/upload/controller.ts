import * as FileSystem from "expo-file-system/legacy";
import { ApiError } from "@/api/errors";
import { useUploadStore } from "./store";
import { uploadOne } from "./runner";
import { startOfBackupUpload } from "./backupStart";
import { watchRemoval } from "./cancel";
import { queryClient } from "@/lib/queryClient";
import { useUploadBlock } from "./uploadBlock";
import { NoAnswerError, UploadHttpError } from "./uploadError";
import { t } from "@/lib/i18n";
import { getConcurrencyCap, getBackupConcurrencyCap, startPacingMonitor } from "./pacing";
import { classifyOutcome, WORKSPACE_CODES, type Outcome } from "@/backup/transport/outcomes";


// Server says the workspace is at its concurrent-upload cap → wait and retry,
// with a backoff that doubles up to CAP_BACKOFF_MAX_MULTIPLE times the base
// delay and gives up after CAP_MAX_RETRIES (about 40 minutes in production). It used to retry forever at a flat 5s: a slot that never
// frees (a session the server lost track of, another device holding them all)
// had the phone re-asking every 5s for the rest of the session, on battery.
// The item ends as an error the user can retry, not as a silent hot loop.
const CONCURRENCY_LIMIT_MARKER = "uploads in progress";
const CAP_MAX_RETRIES = 40;
const CAP_BACKOFF_MAX_MULTIPLE = 12;
/**
 * Workspace-wide failures - retrying other files is pointless, so abort the
 * batch. Each marker carries the reason CODE the server's backup_failed
 * notification is built from (spec §5.9, `BACKUP_PAUSE_REASONS` in
 * apps/api/src/lib/notifications/backup.ts).
 *
 * The code is what travels, never the message. The message here is an API
 * error string handed straight through from `ApiError`, and the notification
 * renders {reason} into a push payload and an email body - so the server maps
 * a code of its own choosing and this end never gets to write copy.
 */
const FATAL_MARKERS = [
  ["storage limit", "storage_limit"],
  ["not a member", "not_a_member"],
  ["upload permission", "upload_permission"],
] as const;

export type BackupPauseReasonCode =
  | "storage_limit" | "not_a_member" | "upload_permission" | "other";

/**
 * Which fatal cause a message names, for the server report.
 *
 * `other` is deliberate rather than a failure: a marker added above without a
 * code here, or a fatal path that reaches the block store from somewhere else,
 * still produces a report - one with a vaguer sentence, which is worth far
 * more than no notification at all.
 */
export function fatalReasonCode(msg: string): BackupPauseReasonCode {
  const m = (msg ?? "").toLowerCase();
  const named = FATAL_MARKERS.find(([marker]) => m.includes(marker))?.[1];
  // What a full account is told ("You've used 10 GB of 10 GB ... Empty the
  // trash to free up space") names no limit.
  return named ?? (/free up space|space is full/.test(m) ? "storage_limit" : "other");
}
// Transient failures - retry a bounded number of times before giving up.
const TRANSIENT_MARKERS = ["network", "nsurlerror", "timed out", "timeout", "connection", "upload failed (5"];
const MAX_TRANSIENT_RETRIES = 3;

let RETRY_DELAY_MS = 5000;
let INVALIDATE_WINDOW_MS = 5000;
let active = 0;
let backoffUntil = 0;
const transientRetries = new Map<string, number>();
const capRetries = new Map<string, number>();

// Test hook: shrink the retry backoff so specs don't wait seconds.
export function __setUploadRetryDelay(ms: number): void {
  RETRY_DELAY_MS = ms;
}

/** How long to wait after the n-th consecutive cap answer for one item:
 * doubling from the base delay, capped at CAP_BACKOFF_MAX_MULTIPLE of it
 * (5s -> 60s in production; scales with the test hook's shorter base). */
export function capBackoffMs(attempt: number, base: number = RETRY_DELAY_MS): number {
  return base * Math.min(2 ** Math.max(0, attempt - 1), CAP_BACKOFF_MAX_MULTIPLE);
}

// Test hook: shrink the invalidation window so specs don't wait seconds.
// Also resets the coalescer so a pending trailing timer from an earlier spec
// (scheduled under the old window) can't swallow the next one.
export function __setInvalidateWindow(ms: number): void {
  INVALIDATE_WINDOW_MS = ms;
  if (invalidateTimer) {
    clearTimeout(invalidateTimer);
    invalidateTimer = null;
  }
  lastInvalidateAt = 0;
}

// Coalesce file-list invalidation. One manual upload still refreshes the list
// instantly, but a backup finishing a photo every couple of seconds must not
// refetch the visible Files list per photo (it read as the list "refreshing"
// constantly, and cost one API request per photo). At most one invalidation
// per window + a trailing one so the final photos always appear.
let lastInvalidateAt = 0;
let invalidateTimer: ReturnType<typeof setTimeout> | null = null;
// Both roots, every time. An uploaded photo lands in the workspace-wide photo
// library as well as in a folder listing, and ["library"] is a separate query
// root - ["files"] does not partial-match it, so invalidating only that left
// the Library tab showing a library the phone had just added to.
function invalidateFileViews(): void {
  queryClient.invalidateQueries({ queryKey: ["files"] });
  queryClient.invalidateQueries({ queryKey: ["library"] });
}
function invalidateFilesCoalesced(): void {
  const now = Date.now();
  if (now - lastInvalidateAt >= INVALIDATE_WINDOW_MS) {
    lastInvalidateAt = now;
    invalidateFileViews();
    return;
  }
  if (!invalidateTimer) {
    invalidateTimer = setTimeout(() => {
      invalidateTimer = null;
      lastInvalidateAt = Date.now();
      invalidateFileViews();
    }, INVALIDATE_WINDOW_MS - (now - lastInvalidateAt));
  }
}

/**
 * Workspace-wide (fatal) upload error - quota / membership / permission.
 * Exposed so the backup orchestrator's large-file loop can halt the run on the
 * same errors that abort the small-file batch here. `code` is the server's,
 * where a backup upload has it: it decides before the words, which may name no
 * marker.
 */
export function isFatalUploadError(msg: string, code?: string | null): boolean {
  if (code && (WORKSPACE_CODES as readonly string[]).includes(code.toLowerCase())) return true;
  return classifyUploadError(msg) === "fatal";
}

export type ErrorKind = "cap" | "fatal" | "transient" | "hard";
/**
 * Which way a failure goes. The markers match the server's text and the native
 * error text; our own wording is translated, so an HTTP failure of ours is read
 * from its status (UploadHttpError), and a connection that failed from the kind
 * of error, never from the words.
 */
export function classifyUploadError(msg: string, err?: unknown): ErrorKind {
  const m = msg.toLowerCase();
  if (m.includes(CONCURRENCY_LIMIT_MARKER)) return "cap";
  if (FATAL_MARKERS.some(([f]) => m.includes(f))) return "fatal";
  if (TRANSIENT_MARKERS.some((marker) => m.includes(marker))) return "transient";
  if (err instanceof UploadHttpError && err.status !== null && err.status >= 500) return "transient";
  // No answer at all, from the upload task or from the API client.
  if ((err instanceof NoAnswerError && !err.local) || (err instanceof ApiError && err.status === 0)) return "transient";
  // A server that failed or is busy, asked through the API client. Uploads that
  // are switched off are not: nothing changes in the seconds between two tries.
  if (err instanceof ApiError && err.status >= 500 && err.code !== "surface_disabled") return "transient";
  return "hard";
}

/** Backup items carry this prefix (orchestrator.ts); the user's own picks never do. */
const BACKUP_ID_PREFIX = "bk_";

function isBackupItem(id: string): boolean {
  return id.startsWith(BACKUP_ID_PREFIX);
}

/**
 * The backup engine's reading of a failed upload, for `bk_` items only. The
 * engine's one outcome table (backup/transport/outcomes.ts) decides whether a
 * failure is the transport's (`wait`: the file is fine, try again), the
 * file's (`charge`) or the workspace's (`fatal`). Here that maps onto the
 * pump's own retry kinds; the ledger side of the same verdict is the
 * completion subscription's. The user's own uploads keep classifyUploadError
 * as it is: their retry rules are the dock's, not the backup engine's.
 */
export function classifyBackupUploadError(msg: string, err?: unknown): ErrorKind {
  if (msg.toLowerCase().includes(CONCURRENCY_LIMIT_MARKER)) return "cap";
  // Only a refusal of the workspace may abort the queue (the user's own picks
  // are in it too) and raise the persisted block. A file refused for its type
  // or its size fails alone.
  if (isFatalUploadError(msg, err instanceof ApiError ? err.code : null)) return "fatal";
  return backupOutcome(msg, err).verdict === "wait" ? "transient" : "hard";
}

function backupOutcome(msg: string, err?: unknown): Outcome {
  return classifyOutcome({ error: err, message: msg, source: "pump" });
}

/**
 * The deadline past which the pump starts no new backup item. A bounded
 * background run (an Android worker wake) sets it for its own window and the
 * next unbounded run clears it; items it leaves queued are taken out by
 * the orchestrator with their ledger rows untouched. The user's own uploads
 * are never held by it.
 */
let backupPumpDeadlineMs: number | null = null;

export function setBackupPumpDeadline(deadlineMs: number | null): void {
  const before = backupPumpDeadlineMs;
  backupPumpDeadlineMs = deadlineMs != null && Number.isFinite(deadlineMs) ? deadlineMs : null;
  // Lifted or moved later: items the old deadline held go again now. Nothing
  // else would start them, since the scan skips a file that is already queued.
  if (before != null && (backupPumpDeadlineMs == null || backupPumpDeadlineMs > before)) pump();
}

/** The window behind the deadline in force closed early: nothing more starts
 * from now. Leaves a pump without a deadline alone, because a run the user
 * started since has lifted it and the queue is that run's. */
export function closeBackupPumpWindow(now = Date.now()): void {
  if (backupPumpDeadlineMs != null && backupPumpDeadlineMs > now) backupPumpDeadlineMs = now;
}

/** True while a bounded run's deadline is in force and has passed. */
export function isBackupPumpPastDeadline(now = Date.now()): boolean {
  return backupPumpDeadlineMs != null && now >= backupPumpDeadlineMs;
}

/**
 * Whether small backup files go out on a foreground URLSession right now. Only
 * the overnight session asks for it, while its screen is up (see
 * OVERNIGHT_FOREGROUND_SESSION in backup/overnight.ts). The user's own uploads
 * and the parts of a large file never do.
 */
let backupForegroundSession = false;

export function setBackupForegroundSession(on: boolean): void {
  backupForegroundSession = on;
}

/** Backup items still on the pump's hands: queued or mid-upload. */
function backupItemsInFlight(): boolean {
  // Past a deadline in force the pump starts nothing more, so a queued backup
  // item is not on its way: it goes back to the ledger (the orchestrator's
  // dropUnstartedBackupItems), it is not waited for. runItem puts one back in
  // the queue when the window closed while it was asking the ledger; without
  // this, that item would hold the drain until its limit.
  const past = isBackupPumpPastDeadline();
  return useUploadStore.getState().items.some(
    (i) => isBackupItem(i.id) && (i.status === "uploading" || (i.status === "queued" && !past)),
  );
}

/**
 * Resolves once no backup item is queued or uploading, or at `deadlineMs`,
 * whichever is first. The background handler awaits this so the process is
 * not torn down with uploads in flight; a deadline in the past resolves at
 * once. Never rejects.
 */
export function drainPump(deadlineMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let unsubscribe: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (unsubscribe) { unsubscribe(); unsubscribe = null; }
      if (timer) { clearTimeout(timer); timer = null; }
      resolve();
    };
    if (!backupItemsInFlight()) { resolve(); return; }
    const left = deadlineMs - Date.now();
    if (!(left > 0)) { resolve(); return; }
    unsubscribe = useUploadStore.subscribe(() => { if (!backupItemsInFlight()) finish(); });
    // setTimeout caps at a 32-bit delay; an unbounded wait has no timer.
    if (Number.isFinite(left)) timer = setTimeout(finish, Math.min(left, 2_147_000_000));
  });
}

// A workspace-wide error (quota / access): fail every still-queued item
// with the same reason so the run stops instead of erroring hundreds of files.
function abortBatch(reason: string): void {
  useUploadBlock.getState().setReason(reason); // pause auto-backups until a manual retry
  useUploadStore.setState((s) => ({
    items: s.items.map((i) => (i.status === "queued" ? { ...i, status: "error", progress: 0, error: reason, failure: undefined } : i)),
  }));
}

// Backup items sit out a policy hold (Wi-Fi-only off Wi-Fi, charging-only off
// the charger); the user's own picks are never held by it.
function nextQueued(includeBackup: boolean) {
  const backupAllowed = includeBackup && !isBackupPumpPastDeadline();
  return useUploadStore.getState().items.find(
    (i) => i.status === "queued" && (backupAllowed || !isBackupItem(i.id)),
  );
}

async function runItem(id: string) {
  const item = useUploadStore.getState().items.find((i) => i.id === id);
  if (!item) { active -= 1; pump(); return; }
  const removal = watchRemoval(id);
  try {
    const onItsWay = isBackupItem(id) ? await startOfBackupUpload(id) : undefined;
    if (onItsWay === null || removal.signal.aborted) return;
    // The window may have closed over that question: back in the queue, with
    // the others that did not get to start.
    if (isBackupItem(id) && isBackupPumpPastDeadline()) {
      useUploadStore.getState().patch(id, { status: "queued", progress: 0 });
      return;
    }
    // Throttle progress writes (~every 2%) so a fast upload doesn't flood the
    // store with re-renders; the dock's own 1s tick keeps speed/ETA moving.
    let lastEmit = 0;
    const { fileId, sizeBytes } = await uploadOne(
      item,
      item.workspaceId,
      (p) => {
        onItsWay?.();
        if (p - lastEmit >= 0.02 || p >= 1) {
          lastEmit = p;
          useUploadStore.getState().patch(id, { progress: p });
        }
      },
      {
        // A large file's multipart session lives on the item, so a retry resumes
        // it rather than opening a second one and holding a second slot.
        onSession: (s) => useUploadStore.getState().patch(id, { resumableSession: s }),
        // So does the key a small file is sent under: a retry has to use it again.
        onKey: (k) => useUploadStore.getState().patch(id, { uploadKey: k }),
        // Waiting for a slot: ask with the small init call, as often as it takes,
        // instead of sending the whole file each time only to hear no.
        askFirst: capRetries.has(id),
        signal: removal.signal,
        ...(backupForegroundSession && isBackupItem(id) ? { sessionType: FileSystem.FileSystemSessionType.FOREGROUND } : {}),
      },
    );
    transientRetries.delete(id);
    capRetries.delete(id);
    useUploadStore.getState().patch(id, {
      // The key is used up as well: the backup sends a file again whose stored
      // size is wrong, and must not be answered with that same file.
      status: "done", progress: 1, fileId, resumableSession: null, uploadKey: undefined,
      ...(sizeBytes != null ? { uploadedBytes: sizeBytes } : {}),
    });
    // The extracted Live Photo video was only ever needed to reach the
    // server; once it has, its cache copy is dead weight (a retry re-extracts
    // it rather than needing it).
    const done = useUploadStore.getState().items.find((i) => i.id === id);
    if (done?.pairedTempUri) void FileSystem.deleteAsync(done.pairedTempUri, { idempotent: true }).catch(() => {});
    invalidateFilesCoalesced();
  } catch (e) {
    // Taken off the queue while it was on its way (Stop, sign-out). There is no
    // row left to mark, and the others have no reason to wait for it.
    if (removal.signal.aborted) {
      transientRetries.delete(id);
      capRetries.delete(id);
      return;
    }
    const msg = e instanceof Error ? e.message : t("common.error.uploadFailed");
    const failure = isBackupItem(id) ? { failure: backupOutcome(msg, e) } : {};
    switch (isBackupItem(id) ? classifyBackupUploadError(msg, e) : classifyUploadError(msg, e)) {
      case "cap": {
        const n = (capRetries.get(id) ?? 0) + 1;
        if (n <= CAP_MAX_RETRIES) {
          capRetries.set(id, n);
          backoffUntil = Date.now() + capBackoffMs(n);
          useUploadStore.getState().patch(id, { status: "queued", progress: 0, error: undefined });
        } else {
          capRetries.delete(id);
          useUploadStore.getState().patch(id, { status: "error", error: msg, ...failure });
        }
        break;
      }
      case "fatal":
        transientRetries.delete(id);
        abortBatch(msg);
        useUploadStore.getState().patch(id, { status: "error", error: msg, ...failure });
        break;
      case "transient": {
        const n = (transientRetries.get(id) ?? 0) + 1;
        if (n <= MAX_TRANSIENT_RETRIES) {
          transientRetries.set(id, n);
          backoffUntil = Date.now() + RETRY_DELAY_MS;
          useUploadStore.getState().patch(id, { status: "queued", progress: 0, error: undefined });
        } else {
          transientRetries.delete(id);
          useUploadStore.getState().patch(id, { status: "error", error: msg, ...failure });
        }
        break;
      }
      default:
        transientRetries.delete(id);
        useUploadStore.getState().patch(id, { status: "error", error: msg, ...failure });
    }
  } finally {
    removal.done();
    active -= 1;
    pump();
  }
}

function pump() {
  const now = Date.now();
  if (now < backoffUntil) {
    setTimeout(pump, backoffUntil - now);
    return;
  }
  // Cap is dynamic: thermal/battery pacing can shrink it to 1 or pause at 0,
  // and a network/charger policy hold parks backup items at 0 on their own.
  while (active < getConcurrencyCap()) {
    const next = nextQueued(getBackupConcurrencyCap() > 0);
    if (!next) break;
    active += 1;
    if (useUploadStore.getState().batchStartedAt == null) {
      useUploadStore.getState().setBatchStartedAt(Date.now());
    }
    useUploadStore.getState().patch(next.id, { status: "uploading", progress: 0, error: undefined });
    void runItem(next.id);
  }
  if (active === 0 && !useUploadStore.getState().items.some((i) => i.status === "uploading" || i.status === "queued")) {
    useUploadStore.getState().setBatchStartedAt(null);
  }
}

export function startUploads(): void {
  // Idempotent: watches thermal + charging and re-kicks the pump when the cap
  // rises again (auto-resume after a thermal pause).
  startPacingMonitor(pump);
  pump();
}

export function retryItem(id: string): void {
  transientRetries.delete(id);
  capRetries.delete(id);
  useUploadStore.getState().patch(id, { status: "queued", error: undefined, failure: undefined, progress: 0 });
  pump();
}

// There is no `retryAll` any more. It existed for UploadDock's footer button;
// the orbit sheet retries one row at a time, so a bulk version had no caller
// and nothing cleared `transientRetries` / `capRetries` wholesale.
