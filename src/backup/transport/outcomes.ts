import { ApiError } from "@/api";
import { NoAnswerError, UploadHttpError } from "@/upload/uploadError";
import { SESSION_COMPLETED_CODE, WRITES_PAUSED_CODE, WRITES_PAUSED_DEFAULT_RETRY_S, WRITES_PAUSED_MARKER, WritesPausedError } from "../directApi";

/**
 * One reading of every failed outcome the backup engine sees.
 *
 * `wait`: the file is fine and the row stays plannable; nothing is charged to
 * it. `charge`: the failure says something about the file (unreadable, empty,
 * an unknown refusal) and costs an attempt. `fatal`: the server said no to the
 * whole workspace (quota, permission, a type it will not take); the row is
 * charged and the caller blocks the workspace.
 *
 * `holdMs`, when set, is how long the row (or the workspace) should wait
 * before it is planned again.
 */
export type OutcomeVerdict = "wait" | "charge" | "fatal";
export type OutcomeSource = "put" | "complete" | "init" | "stage" | "pump" | "resign";
export interface OutcomeInput {
  error?: unknown;
  code?: string | null;
  httpStatus?: number | null;
  message?: string | null;
  /** Seconds the server asked for, when the refusal carried `retry_after_s`
   * or a Retry-After header. Also read from an `ApiError` in `error`. */
  retryAfterS?: number | null;
  source: OutcomeSource;
}
export interface Outcome { verdict: OutcomeVerdict; reason: string; holdMs?: number }

/** A storage 5xx on the PUT: the bucket is having a moment, not the file. */
export const SERVER_ERROR_HOLD_MS = 15 * 60 * 1000;
/** Default hold for `busy` / `writes_paused` when the server named no time. */
export const DEFAULT_BUSY_HOLD_MS = WRITES_PAUSED_DEFAULT_RETRY_S * 1000;

/** What a background PUT answers when its presigned URL has expired. */
export const EXPIRED_LINK_STATUS = 403;

/** The native session's error text for a task that did not survive a relaunch. */
export const TASK_MISSING_AFTER_RELAUNCH = "task missing after relaunch";
/** The server's codeless init-batch refusals: a fault of ours, not a verdict
 * on the file. Same words as `apps/api/src/lib/upload/direct-open.ts` and
 * `storage-allowance.ts`. */
export const NOT_STARTED_MESSAGE = "Could not start the upload";
export const RACE_MESSAGE = "Another upload just filled the remaining space - try again.";
export const BUSY_MESSAGE = "Storage is temporarily busy - try again in a moment.";

/** Completion refusals the row waits through. `busy` and `not_uploaded` mean
 * ask again; `not_found` and `not_pending` mean the session is gone and the
 * row has to be opened again. */
export const COMPLETE_WAIT_CODES = ["not_uploaded", "busy", "not_found", "not_pending"] as const;
export const COMPLETE_REOPEN_CODES = ["not_found", "not_pending"] as const;
/** Resign refusals: the session is gone (open it again) or ours to retry. */
export const RESIGN_REOPEN_CODES = ["not_found", "not_pending", "expired"] as const;
export const RESIGN_RETRY_CODES = ["not_started", "busy"] as const;
/**
 * The server finished this session itself, so the file is stored and the row
 * is uploaded. Ask this BEFORE `classifyOutcome`: it is not a failure, and the
 * verdict below is only a fallback for a caller that did not.
 *
 * The other half of the same situation never gets here at all: complete-direct
 * lists such a session under `completed`, with `already_completed: true`.
 */
export function isCompletedElsewhere(code: string | null | undefined): boolean {
  return lower(code) === SESSION_COMPLETED_CODE;
}
/** Init-batch refusal codes that say "not now" rather than "no". */
export const INIT_WAIT_CODES = ["not_started", "race", "busy"] as const;
/** Staging outcomes that are about the window or the device, not the file. */
export const STAGE_WAIT_REASONS = ["deadline", "network_required", "busy", "budget", "nospace"] as const;
/** Staging outcomes that are the file's fault. */
export const STAGE_CHARGE_REASONS = ["unreadable", "empty"] as const;

/**
 * Lower-case fragments of error text, from the native session and the API,
 * that mean the transport failed rather than the file. The i18n keys the
 * engine itself writes for the same situations are in
 * `PLATFORM_ERROR_I18N`; the heal step renders both.
 */
export const PLATFORM_ERROR_PATTERNS = [
  TASK_MISSING_AFTER_RELAUNCH,
  "job missing after relaunch",
  "http 403",
  "http 0",
  "timed out",
  "timeout",
  "network",
  "nsurlerror",
  "cancelled",
  "canceled",
  "connection",
  "not_found",
  "not_pending",
  NOT_STARTED_MESSAGE.toLowerCase(),
  RACE_MESSAGE.toLowerCase(),
  BUSY_MESSAGE.toLowerCase(),
] as const;

/**
 * Product switch: whether the once-per-version heal also releases rows retired
 * with "could not read this item". An original that would not download inside
 * a closing window and one that can never be read were recorded with the same
 * sentence, so the text cannot tell them apart. Off: they stay on the Failed
 * screen, where Retry releases them. Rows written from this build on carry the
 * code `unreadable` beside the sentence, so they can be counted on their own.
 */
export const HEAL_UNREADABLE_ROWS = false;
export const UNREADABLE_I18N_KEY = "backup.error.couldNotReadThisItemFromTheLibrary";

/** The engine's own translated wordings for platform-caused failures, as
 * `t(key, values)` arguments, so the heal step can render them in the current
 * locale as well as in English. */
export const PLATFORM_ERROR_I18N: ReadonlyArray<{ key: string; values?: Record<string, string> }> = [
  { key: "backup.error.jobMissingAfterRelaunch" },
  { key: "backup.error.objectNeverRegistered" },
  { key: "backup.label.httpHttpStatus", values: { httpStatus: "403" } },
  { key: "backup.label.httpHttpStatus", values: { httpStatus: "0" } },
];

/** The refusals that are the workspace's: they may stop its other files too.
 * The code decides, for what the server writes beside it may name neither a
 * limit nor a quota ("You've used 10 GB of 10 GB"). `quota` is what
 * complete-direct answers, `quota_exceeded` the calls that open an upload. */
export const WORKSPACE_CODES = ["quota_exceeded", "quota", "storage_limit", "not_a_member", "upload_permission"] as const;

/** Server refusals no retry can change, by code and by text: the workspace's
 * (quota, membership, permission) and the file's own (a type or a size the
 * server will not take). Only the first kind may stop other files, and that
 * is the caller's decision: it blocks on `isFatalUploadError`
 * (`src/upload/controller.ts`), never on this verdict alone. */
export const FATAL_CODES = ["quota_exceeded", "quota", "storage_limit", "not_a_member", "upload_permission", "forbidden", "file_too_large", "forbidden_type"] as const;
export const FATAL_PATTERNS = ["storage limit", "quota", "not a member", "upload permission", "too large", "forbidden", "file type", "not allowed"] as const;

const WAIT_PATTERNS: readonly string[] = PLATFORM_ERROR_PATTERNS;

function lower(s: unknown): string {
  return typeof s === "string" ? s.toLowerCase() : "";
}

function includesAny(text: string, patterns: readonly string[]): boolean {
  return text.length > 0 && patterns.some((p) => text.includes(p));
}

function holdFromRetryAfter(retryAfterS: number | null | undefined, fallbackMs: number): number {
  return typeof retryAfterS === "number" && Number.isFinite(retryAfterS) && retryAfterS > 0 ? retryAfterS * 1000 : fallbackMs;
}

/** Pulls code, status, message and retry-after out of whatever was thrown or
 * handed over, so the table below judges one shape. Explicit fields win. */
function normalise(input: OutcomeInput): { code: string | null; status: number | null; message: string; retryAfterS: number | null; writesPaused: boolean } {
  const e = input.error;
  let code = input.code ?? null;
  let status = input.httpStatus ?? null;
  let message = input.message ?? "";
  let retryAfterS = input.retryAfterS ?? null;
  let writesPaused = false;
  if (e instanceof WritesPausedError) {
    writesPaused = true;
    retryAfterS ??= e.retryAfterS;
    message ||= e.message;
  } else if (e instanceof ApiError) {
    code ??= e.code ?? null;
    status ??= e.status;
    message ||= e.message;
    retryAfterS ??= e.retryAfterS ?? null;
  } else if (e instanceof UploadHttpError) {
    status ??= e.status;
    message ||= e.message;
  } else if (e instanceof NoAnswerError) {
    // Our wording of a lost connection is translated, so it is read from the
    // kind of error. `local` means the phone could not read the file.
    if (!e.local) status ??= 0;
    message ||= e.message;
  } else if (e instanceof Error) {
    message ||= e.message;
  } else if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    if (typeof o.code === "string") code ??= o.code;
    if (typeof o.error === "string") message ||= o.error;
    if (typeof o.message === "string") message ||= o.message;
    if (typeof o.retry_after_s === "number") retryAfterS ??= o.retry_after_s;
    if (typeof o.httpStatus === "number") status ??= o.httpStatus;
  } else if (typeof e === "string") {
    message ||= e;
  }
  if (code === WRITES_PAUSED_CODE || message.includes(WRITES_PAUSED_MARKER)) writesPaused = true;
  return { code, status, message, retryAfterS, writesPaused };
}

export function classifyOutcome(input: OutcomeInput): Outcome {
  const { code, status, message, retryAfterS, writesPaused } = normalise(input);
  const text = lower(message);
  const lowCode = lower(code);

  // The server holds writes for a while and said for how long. Never a strike.
  if (writesPaused) return { verdict: "wait", reason: "writes_paused", holdMs: holdFromRetryAfter(retryAfterS, DEFAULT_BUSY_HOLD_MS) };

  // Not a failure: see isCompletedElsewhere. Charged so that a caller which
  // never asks cannot come back to the same finished session for good.
  if (isCompletedElsewhere(code)) return { verdict: "charge", reason: "completed_elsewhere" };

  // A presigned URL that ran out answers the PUT with 403 ("Forbidden",
  // "AccessDenied"): the link expired, the file is fine. Read before the fatal
  // words below, which are about answers from our own API, not from storage.
  // The in-process pump has no such link: it talks to our API, where a 403 is
  // a refusal (no upload permission, not a member) and is read as one.
  if (input.source === "put" && (status === EXPIRED_LINK_STATUS || text.includes("http 403"))) return { verdict: "wait", reason: "expired_link" };

  // The server said no to the workspace, not to this one file.
  if (input.source !== "put" && (FATAL_CODES.includes(lowCode as (typeof FATAL_CODES)[number]) || includesAny(text, FATAL_PATTERNS))) {
    return { verdict: "fatal", reason: lowCode || "refused" };
  }

  switch (input.source) {
    case "stage": {
      const reason = lowCode || text;
      if (STAGE_WAIT_REASONS.includes(reason as (typeof STAGE_WAIT_REASONS)[number])) return { verdict: "wait", reason };
      if (STAGE_CHARGE_REASONS.includes(reason as (typeof STAGE_CHARGE_REASONS)[number])) return { verdict: "charge", reason };
      return { verdict: "charge", reason: reason || "unknown" };
    }
    case "complete": {
      if (COMPLETE_REOPEN_CODES.includes(lowCode as (typeof COMPLETE_REOPEN_CODES)[number])) return { verdict: "wait", reason: "reopen" };
      if (lowCode === "busy") return { verdict: "wait", reason: "busy", holdMs: holdFromRetryAfter(retryAfterS, DEFAULT_BUSY_HOLD_MS) };
      if (lowCode === "not_uploaded") return { verdict: "wait", reason: "not_uploaded" };
      break;
    }
    case "init": {
      if (INIT_WAIT_CODES.includes(lowCode as (typeof INIT_WAIT_CODES)[number])) {
        return lowCode === "busy"
          ? { verdict: "wait", reason: "busy", holdMs: holdFromRetryAfter(retryAfterS, DEFAULT_BUSY_HOLD_MS) }
          : { verdict: "wait", reason: lowCode };
      }
      // A refusal without a code is a fault of ours (NOT_STARTED, the storage
      // race, a busy ledger): the row waits, it is not charged. A refusal
      // entry carries no HTTP status; a thrown answer does, and is read below.
      if (!lowCode && status === null) return { verdict: "wait", reason: "refusal" };
      break;
    }
    case "resign": {
      if (RESIGN_REOPEN_CODES.includes(lowCode as (typeof RESIGN_REOPEN_CODES)[number])) return { verdict: "wait", reason: "reopen" };
      if (RESIGN_RETRY_CODES.includes(lowCode as (typeof RESIGN_RETRY_CODES)[number])) return { verdict: "wait", reason: "busy", holdMs: holdFromRetryAfter(retryAfterS, DEFAULT_BUSY_HOLD_MS) };
      // A refusal of a re-sign never says anything about the file.
      if (status === null) return { verdict: "wait", reason: "reopen" };
      break;
    }
    case "put":
    case "pump":
      break;
  }

  // Transport answers, from the native session or the API client.
  if (status === 0) return { verdict: "wait", reason: "no_answer" };
  if (status !== null && status >= 500) {
    return { verdict: "wait", reason: "server_error", holdMs: status === 503 && retryAfterS ? holdFromRetryAfter(retryAfterS, SERVER_ERROR_HOLD_MS) : SERVER_ERROR_HOLD_MS };
  }
  if (text.includes(TASK_MISSING_AFTER_RELAUNCH)) return { verdict: "wait", reason: "task_missing" };
  if (input.source === "pump" && (status === EXPIRED_LINK_STATUS || text.includes("http 403"))) return { verdict: "charge", reason: "refused" };
  if (includesAny(text, WAIT_PATTERNS)) {
    if (text.includes("http 403")) return { verdict: "wait", reason: "expired_link" };
    if (/\bhttp 5\d\d\b/.test(text)) return { verdict: "wait", reason: "server_error", holdMs: SERVER_ERROR_HOLD_MS };
    return { verdict: "wait", reason: "transport" };
  }
  if (/\bhttp 5\d\d\b/.test(text)) return { verdict: "wait", reason: "server_error", holdMs: SERVER_ERROR_HOLD_MS };

  return { verdict: "charge", reason: lowCode || "unknown" };
}
