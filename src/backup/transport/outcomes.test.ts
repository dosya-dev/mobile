jest.mock("@/api", () => ({
  apiRequest: jest.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    retryAfterS?: number;
    constructor(message: string, status: number, code?: string, retryAfterS?: number) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
      this.retryAfterS = retryAfterS;
    }
  },
}));

import { ApiError } from "@/api";
import { vectors } from "../testing/outcomeVectors.json";
import { WritesPausedError } from "../directApi";
import {
  classifyOutcome, isCompletedElsewhere, SERVER_ERROR_HOLD_MS, DEFAULT_BUSY_HOLD_MS, PLATFORM_ERROR_PATTERNS, PLATFORM_ERROR_I18N,
  RACE_MESSAGE, BUSY_MESSAGE, NOT_STARTED_MESSAGE, TASK_MISSING_AFTER_RELAUNCH, type OutcomeInput,
} from "./outcomes";

describe("classifyOutcome", () => {
  const cases: Array<[string, OutcomeInput, { verdict: string; reason?: string; holdMs?: number }]> = [
    // The PUT, as the native session reports it.
    ["403 on the PUT is an expired link", { source: "put", httpStatus: 403, message: "HTTP 403: AccessDenied" }, { verdict: "wait", reason: "expired_link" }],
    ["403 text without a status, same reading", { source: "put", message: "HTTP 403" }, { verdict: "wait", reason: "expired_link" }],
    ["403 whose body says Forbidden is still the link, not a workspace refusal", { source: "put", httpStatus: 403, message: "HTTP 403: Forbidden" }, { verdict: "wait", reason: "expired_link" }],
    ["HTTP 0 waits", { source: "put", httpStatus: 0, message: "HTTP 0" }, { verdict: "wait" }],
    ["a timeout waits", { source: "put", message: "The request timed out." }, { verdict: "wait" }],
    ["a cancelled task waits", { source: "put", message: "cancelled" }, { verdict: "wait" }],
    ["a network error waits", { source: "put", message: "The network connection was lost." }, { verdict: "wait" }],
    ["an NSURLError waits", { source: "put", message: "NSURLErrorDomain -1001" }, { verdict: "wait" }],
    ["task missing after relaunch waits", { source: "put", message: TASK_MISSING_AFTER_RELAUNCH }, { verdict: "wait", reason: "task_missing" }],
    ["a storage 5xx waits with a 15-minute hold", { source: "put", httpStatus: 503, message: "HTTP 503" }, { verdict: "wait", reason: "server_error", holdMs: SERVER_ERROR_HOLD_MS }],
    ["a storage 5xx by text alone, same hold", { source: "put", message: "HTTP 500: InternalError" }, { verdict: "wait", reason: "server_error", holdMs: SERVER_ERROR_HOLD_MS }],
    // complete-direct refusals.
    ["not_uploaded keeps asking", { source: "complete", code: "not_uploaded", message: "No object has been uploaded for this session" }, { verdict: "wait", reason: "not_uploaded" }],
    ["busy honours retry_after_s", { source: "complete", code: "busy", retryAfterS: 7 }, { verdict: "wait", reason: "busy", holdMs: 7000 }],
    ["busy without a time uses the default hold", { source: "complete", code: "busy" }, { verdict: "wait", reason: "busy", holdMs: DEFAULT_BUSY_HOLD_MS }],
    ["not_found after the sweep reopens", { source: "complete", code: "not_found", message: "Upload session not found" }, { verdict: "wait", reason: "reopen" }],
    ["not_pending reopens", { source: "complete", code: "not_pending", message: "Upload session is already failed" }, { verdict: "wait", reason: "reopen" }],
    ["a size mismatch is charged", { source: "complete", code: "size_mismatch", message: "Object is 1 bytes, session declared 2" }, { verdict: "charge" }],
    ["a permission refusal at completion is fatal", { source: "complete", code: "refused", message: "You don't have upload permission in this workspace" }, { verdict: "fatal" }],
    // init-batch refusals.
    ["not_started waits", { source: "init", code: "not_started" }, { verdict: "wait" }],
    ["race waits", { source: "init", code: "race" }, { verdict: "wait" }],
    ["init busy waits with retry-after", { source: "init", code: "busy", retryAfterS: 3 }, { verdict: "wait", holdMs: 3000 }],
    ["a codeless refusal waits (NOT_STARTED text)", { source: "init", message: NOT_STARTED_MESSAGE }, { verdict: "wait" }],
    ["a codeless refusal waits (race text)", { source: "init", message: RACE_MESSAGE }, { verdict: "wait" }],
    ["a codeless refusal waits (busy text)", { source: "init", message: BUSY_MESSAGE }, { verdict: "wait" }],
    ["writes_paused is a timed hold", { source: "init", code: "writes_paused", httpStatus: 503, retryAfterS: 45 }, { verdict: "wait", reason: "writes_paused", holdMs: 45_000 }],
    ["a quota refusal is fatal", { source: "init", code: "quota_exceeded", message: "Storage limit reached" }, { verdict: "fatal", reason: "quota_exceeded" }],
    ["a storage-limit text without a code is fatal", { source: "init", message: "Storage limit reached. Upgrade your plan." }, { verdict: "fatal" }],
    ["a too-large file is fatal", { source: "init", code: "file_too_large", message: "File too large for this plan" }, { verdict: "fatal" }],
    // resign-direct refusals.
    ["resign expired reopens the session", { source: "resign", code: "expired" }, { verdict: "wait", reason: "reopen" }],
    ["resign not_pending reopens", { source: "resign", code: "not_pending", message: "Upload session is completed" }, { verdict: "wait", reason: "reopen" }],
    ["resign not_found reopens", { source: "resign", code: "not_found" }, { verdict: "wait", reason: "reopen" }],
    ["resign not_started waits like busy", { source: "resign", code: "not_started" }, { verdict: "wait", reason: "busy", holdMs: DEFAULT_BUSY_HOLD_MS }],
    ["a codeless resign refusal reopens", { source: "resign", message: "unknown" }, { verdict: "wait", reason: "reopen" }],
    ["resign completed is only a fallback charge", { source: "resign", code: "completed", message: "Upload session is already completed" }, { verdict: "charge", reason: "completed_elsewhere" }],
    // Staging.
    ["stage deadline waits", { source: "stage", code: "deadline" }, { verdict: "wait", reason: "deadline" }],
    ["stage network_required waits", { source: "stage", code: "network_required" }, { verdict: "wait", reason: "network_required" }],
    ["stage busy waits", { source: "stage", code: "busy" }, { verdict: "wait" }],
    ["stage unreadable is charged", { source: "stage", code: "unreadable" }, { verdict: "charge", reason: "unreadable" }],
    ["stage empty is charged", { source: "stage", code: "empty" }, { verdict: "charge", reason: "empty" }],
    // The unknown.
    ["an unknown refusal is charged", { source: "complete", code: "weird", message: "something new" }, { verdict: "charge", reason: "weird" }],
    ["nothing at all is charged", { source: "put" }, { verdict: "charge", reason: "unknown" }],
  ];

  it.each(cases)("%s", (_name, input, expected) => {
    expect(classifyOutcome(input)).toMatchObject(expected);
  });

  it("reads the thrown error when the fields are not given", () => {
    expect(classifyOutcome({ source: "init", error: new ApiError("Network request failed", 0) })).toMatchObject({ verdict: "wait", reason: "no_answer" });
    expect(classifyOutcome({ source: "init", error: new ApiError("Server error", 502) })).toMatchObject({ verdict: "wait", reason: "server_error", holdMs: SERVER_ERROR_HOLD_MS });
    expect(classifyOutcome({ source: "init", error: new ApiError("Service temporarily unavailable", 503, undefined, 60) })).toMatchObject({ verdict: "wait", holdMs: 60_000 });
    expect(classifyOutcome({ source: "init", error: new WritesPausedError(30) })).toEqual({ verdict: "wait", reason: "writes_paused", holdMs: 30_000 });
    expect(classifyOutcome({ source: "init", error: new ApiError("Storage limit reached", 400, "quota_exceeded") })).toMatchObject({ verdict: "fatal" });
    expect(classifyOutcome({ source: "complete", error: { session_id: "s", code: "busy", error: "x", retry_after_s: 5 } })).toMatchObject({ verdict: "wait", holdMs: 5000 });
    expect(classifyOutcome({ source: "put", error: new TypeError("fetch blew up") })).toMatchObject({ verdict: "charge" });
    expect(classifyOutcome({ source: "put", error: "The request timed out" })).toMatchObject({ verdict: "wait" });
  });

  it("isCompletedElsewhere names only the server's own completion", () => {
    expect(isCompletedElsewhere("completed")).toBe(true);
    for (const code of ["not_pending", "expired", "", null, undefined]) expect(isCompletedElsewhere(code)).toBe(false);
  });

  // Android's worker is held to the same list (OutcomesTest.kt).
  it("reads every failure Android's worker knows as it does", () => {
    for (const { want, status, ...input } of vectors as { want: unknown; status?: number; source: OutcomeInput["source"] }[]) {
      expect({ input, status, got: JSON.parse(JSON.stringify(classifyOutcome({ ...input, httpStatus: status }))) }).toEqual({ input, status, got: want });
    }
  });

  it("explicit fields win over what the error carries", () => {
    expect(classifyOutcome({ source: "put", error: new ApiError("x", 500), httpStatus: 403 })).toMatchObject({ reason: "expired_link" });
  });

  it("exports the patterns the heal step renders, in English and as i18n arguments", () => {
    for (const p of PLATFORM_ERROR_PATTERNS) expect(p).toBe(p.toLowerCase());
    expect(PLATFORM_ERROR_PATTERNS).toEqual(expect.arrayContaining([TASK_MISSING_AFTER_RELAUNCH, "http 403", "http 0", "timed out", "network", "nsurlerror", "cancelled", "not_found", "not_pending"]));
    expect(PLATFORM_ERROR_I18N.map((x) => x.key)).toEqual(expect.arrayContaining(["backup.error.jobMissingAfterRelaunch", "backup.error.objectNeverRegistered", "backup.label.httpHttpStatus"]));
  });
});
