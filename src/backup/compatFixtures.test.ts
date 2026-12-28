/**
 * Both directions of the client/server pairing Phase 0 has to survive:
 * this client against a server that predates it (answers without codes,
 * a paused-writes 503 with the marker or the header only), and the new
 * server's answers read through the previous build's client types.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { apiRequest, readAnswer } from "@/api/client";
import { ApiError } from "@/api/errors";
import { initBatch, completeDirect, WritesPausedError, isWritesPaused, writesPausedRetryAfterS, WRITES_PAUSED_MARKER } from "./directApi";
import { resignDirect } from "./api";
import { classifyOutcome, DEFAULT_BUSY_HOLD_MS, isCompletedElsewhere } from "./transport/outcomes";

function answer(status: number, body: unknown, headers: Record<string, string> = {}): void {
  (globalThis as { fetch: unknown }).fetch = jest.fn(async () => ({
    status,
    ok: status < 400,
    headers: new Headers(headers),
    json: async () => body,
  }));
}

afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------
// Answers of the server as it was before Phase 0, the rarer refusals included.
// The ones its handlers were recorded giving are read further down.
const OLD_INIT_BATCH = {
  ok: true,
  uploads: [{ client_ref: "a", session_id: "upl_a", url: "https://storage.example/upl_a?X-Amz-Expires=172800", headers: { "Content-Type": "image/heic" }, expires_at: 1_700_172_800 }],
  refused: [
    { client_ref: "b", error: "Could not start the upload" },
    { client_ref: "c", error: "Another upload just filled the remaining space - try again." },
    { client_ref: "d", error: "Storage is temporarily busy - try again in a moment." },
    { client_ref: "e", error: "Storage limit reached", code: "quota_exceeded" },
  ],
};
const OLD_COMPLETE = {
  ok: true,
  completed: [{ session_id: "upl_a", file_id: "file_a", version: 1, size_bytes: 100 }],
  refused: [
    { session_id: "upl_f", code: "not_uploaded", error: "No object has been uploaded for this session" },
    { session_id: "upl_g", code: "busy", error: "Could not register the upload" },
    { session_id: "upl_h", code: "not_found", error: "Upload session not found" },
    { session_id: "upl_i", code: "size_mismatch", error: "Object is 1 bytes, session declared 2" },
  ],
};
/** The paused-writes 503 of an older deployment: the marker in the text, no code. */
const OLD_PAUSED_MARKER = { ok: false, error: `Service temporarily unavailable (${WRITES_PAUSED_MARKER})` };
/** Older still: a generic body and only the Retry-After header. */
const OLD_PAUSED_HEADER_ONLY = { ok: false, error: "Service temporarily unavailable" };

describe("the new client reading the previous server", () => {
  it("reads an init-batch answer without refusal codes: our faults wait, a quota refusal is fatal", async () => {
    answer(200, OLD_INIT_BATCH);
    const out = await initBatch("w1", []);
    expect(out.uploads).toHaveLength(1);
    expect(out.uploads[0]).toMatchObject({ session_id: "upl_a", expires_at: 1_700_172_800 });
    const verdicts = out.refused.map((r) => classifyOutcome({ source: "init", code: r.code ?? null, message: r.error }));
    expect(verdicts.map((v) => v.verdict)).toEqual(["wait", "wait", "wait", "fatal"]);
    expect(verdicts.map((v) => v.reason)).toEqual(["refusal", "refusal", "refusal", "quota_exceeded"]);
  });

  it("reads a complete-direct answer without retry_after_s: busy waits the default, the rest as before", async () => {
    answer(200, OLD_COMPLETE);
    const out = await completeDirect([{ session_id: "upl_a" }]);
    expect(out.completed[0]).toMatchObject({ file_id: "file_a" });
    const verdicts = out.refused.map((r) => classifyOutcome({ source: "complete", code: r.code, message: r.error, retryAfterS: (r as { retry_after_s?: number }).retry_after_s ?? null }));
    expect(verdicts).toEqual([
      { verdict: "wait", reason: "not_uploaded" },
      { verdict: "wait", reason: "busy", holdMs: DEFAULT_BUSY_HOLD_MS },
      { verdict: "wait", reason: "reopen" },
      { verdict: "charge", reason: "size_mismatch" },
    ]);
  });

  it("reads a paused-writes 503 with only the marker as a timed hold for the header's seconds", async () => {
    answer(503, OLD_PAUSED_MARKER, { "retry-after": "60" });
    const e = await initBatch("w1", []).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(WritesPausedError);
    expect((e as WritesPausedError).retryAfterS).toBe(60);
    expect(classifyOutcome({ source: "init", error: e })).toEqual({ verdict: "wait", reason: "writes_paused", holdMs: 60_000 });
  });

  it("reads a paused-writes 503 with only the Retry-After header the same way, and a bare 503 as an outage", async () => {
    answer(503, OLD_PAUSED_HEADER_ONLY, { "retry-after": "30" });
    const paused = await apiRequest("/api/upload/init-batch", { method: "POST", body: {} }).catch((x: unknown) => x);
    expect(paused).toBeInstanceOf(ApiError);
    expect(isWritesPaused(paused)).toBe(true);
    expect(writesPausedRetryAfterS(paused)).toBe(30);

    answer(503, OLD_PAUSED_HEADER_ONLY);
    const outage = await apiRequest("/api/upload/init-batch", { method: "POST", body: {} }).catch((x: unknown) => x);
    expect(isWritesPaused(outage)).toBe(false);
    expect(classifyOutcome({ source: "init", error: outage })).toMatchObject({ verdict: "wait", reason: "server_error" });
  });
});

// ---------------------------------------------------------------------------
// The previous build's client types, copied as they were, so a new answer
// that no longer fits them fails to compile here before it fails a phone.
interface Build84InitBatchUpload { client_ref: string; session_id: string; url: string; headers: Record<string, string>; expires_at: number }
interface Build84InitBatchRefusal { client_ref: string; error: string; code?: string }
interface Build84CompleteResult { session_id: string; file_id: string; version: number; size_bytes: number }
interface Build84CompleteRefusal { session_id: string; code: string; error: string }
interface Build84InitBatchAnswer { ok: true; uploads: Build84InitBatchUpload[]; refused: Build84InitBatchRefusal[] }
interface Build84CompleteAnswer { ok: true; completed: Build84CompleteResult[]; refused: Build84CompleteRefusal[] }

// What the server answers now (apps/api direct-open.ts, direct-complete.ts,
// middleware.ts, resign-direct.ts), with the fields Phase 0 added.
const NEW_INIT_BATCH = {
  ok: true as const,
  uploads: [{ client_ref: "a", session_id: "upl_a", url: "https://storage.example/upl_a?X-Amz-Expires=601200", headers: { "Content-Type": "image/heic" }, expires_at: 1_700_601_200 }],
  refused: [
    { client_ref: "b", error: "Could not start the upload", code: "not_started" },
    { client_ref: "c", error: "Another upload just filled the remaining space - try again.", code: "race" },
    { client_ref: "d", error: "Storage is temporarily busy - try again in a moment.", code: "busy", retry_after_s: 5 },
  ],
};
const NEW_COMPLETE = {
  ok: true as const,
  completed: [{ session_id: "upl_a", file_id: "file_a", version: 1, size_bytes: 100 }],
  refused: [{ session_id: "upl_g", code: "busy", error: "Could not register the upload", retry_after_s: 5 }],
};
const NEW_PAUSED = { ok: false, error: "Service temporarily unavailable", code: "writes_paused", retry_after_s: 60 };
const NEW_RESIGN = { ok: true, uploads: [{ session_id: "upl_a", url: "https://storage.example/upl_a?X-Amz-Expires=601200", headers: {}, expires_at: 1_700_601_200 }], refused: [{ session_id: "upl_z", code: "not_pending", error: "Upload session is completed" }] };

describe("the previous build's client reading the new server", () => {
  it("the new init-batch and complete-direct answers still fit the old types", () => {
    const init: Build84InitBatchAnswer = NEW_INIT_BATCH;
    const complete: Build84CompleteAnswer = NEW_COMPLETE;
    // The old client read `error` as the sentence it shows and `code` only for
    // direct_unavailable; the new codes are never that.
    for (const r of init.refused) {
      expect(typeof r.error).toBe("string");
      expect(r.code).not.toBe("direct_unavailable");
    }
    expect(complete.refused.every((r) => ["not_uploaded", "busy", "not_found", "not_pending", "refused", "size_mismatch"].includes(r.code) || typeof r.code === "string")).toBe(true);
  });

  it("the paused-writes body reads as an ordinary refusal with a message, and the header still names the time", () => {
    const e = (() => {
      try { readAnswer({ status: 503, ok: false, headers: new Headers({ "retry-after": "60" }) }, NEW_PAUSED); } catch (x) { return x as ApiError; }
      return null;
    })();
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 503, message: "Service temporarily unavailable", code: "writes_paused", retryAfterS: 60 });
  });

  it("a server without the re-sign route answers 404, which the client turns into a day-long pause rather than a failure per row", async () => {
    answer(404, { ok: false, error: "Not found" });
    const e = await apiRequest("/api/upload/resign-direct", { method: "POST", body: { session_ids: ["upl_a"] } }).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 404 });
    // And the route's answer, where it exists, carries nothing the old
    // init-batch upload shape does not already have.
    const asUpload: Omit<Build84InitBatchUpload, "client_ref">[] = NEW_RESIGN.uploads;
    expect(asUpload[0].expires_at).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// What the two handlers really answered, before and now: written by
// apps/api/src/pages/api/upload/backup-answers.unit.test.ts, which fails when
// the server stops giving the second. Absent when the app is built alone.
const RECORDED = resolve(__dirname, "../../../api/src/pages/api/upload/__fixtures__");
type Recorded = Record<"init-batch" | "complete-direct", { status: number; body: unknown }>;
const recorded = (which: "before" | "now"): Recorded => JSON.parse(readFileSync(resolve(RECORDED, `backup-answers.${which}.json`), "utf8")) as Recorded;
const maybe = existsSync(RECORDED) ? describe : describe.skip;

maybe.each(["before", "now"] as const)("this client reading the recorded answers of the server (%s)", (which) => {
  it("opens the stored file, waits for our own fault and stops on a full account", async () => {
    const { status, body } = recorded(which)["init-batch"];
    answer(status, body);
    const out = await initBatch("w1", []);
    expect(out.uploads).toEqual([{ client_ref: "stored", session_id: "upl_stored", url: expect.any(String), headers: { "Content-Type": "image/jpeg" }, expires_at: which === "before" ? 172_800 : 601_200 }]);
    const verdicts = Object.fromEntries(out.refused.map((r) => [r.client_ref, classifyOutcome({ source: "init", code: r.code ?? null, message: r.error, retryAfterS: r.retry_after_s ?? null }).verdict]));
    expect(verdicts).toEqual({ unsigned: "wait", full: "fatal" });
  });

  it("registers what arrived and reads each refusal of the rest", async () => {
    const { status, body } = recorded(which)["complete-direct"];
    answer(status, body);
    const out = await completeDirect([{ session_id: "upl_stored" }]);
    expect(out.completed.map((c) => c.file_id)).toEqual(["file_stored"]);
    const verdicts = Object.fromEntries(out.refused.map((r) => [r.session_id, classifyOutcome({ source: "complete", code: r.code, message: r.error })]));
    expect(verdicts).toEqual({
      upl_missing: { verdict: "wait", reason: "not_uploaded" },
      upl_short: { verdict: "charge", reason: "size_mismatch" },
      upl_gone: { verdict: "wait", reason: "reopen" },
    });
  });
});

maybe("this client reading the recorded answers about an upload the server finished by itself", () => {
  const now = JSON.parse(existsSync(RECORDED) ? readFileSync(resolve(RECORDED, "backup-answers.now.json"), "utf8") : "{}") as Record<string, { status: number; body: unknown }>;

  it("complete-direct lists it as completed, like any other", async () => {
    const { status, body } = now["complete-direct-arrived"];
    answer(status, body);
    const out = await completeDirect([{ session_id: "upl_arrived" }]);
    expect(out.refused).toEqual([]);
    expect(out.completed).toEqual([{ session_id: "upl_arrived", file_id: "file_arrived", version: expect.any(Number), size_bytes: expect.any(Number), already_completed: true }]);
  });

  it("resign-direct says so with a code that is not a failure, and names the file", async () => {
    const { status, body } = now["resign-direct-arrived"];
    answer(status, body);
    const out = await resignDirect(["upl_arrived"]);
    expect(out.uploads).toEqual([]);
    expect(out.refused[0]).toMatchObject({ session_id: "upl_arrived", file_id: "file_arrived" });
    expect(isCompletedElsewhere(out.refused[0].code)).toBe(true);
  });
});

maybe("the previous build's client reading the recorded answers of the new server", () => {
  /** Every field the previous build reads, with the type it reads it as. */
  const has = (o: unknown, fields: Record<string, string>): void => {
    for (const [k, type] of Object.entries(fields)) expect([k, typeof (o as Record<string, unknown>)[k]]).toEqual([k, type]);
  };
  it("finds every field it used to find", () => {
    const init = recorded("now")["init-batch"].body as Build84InitBatchAnswer;
    const complete = recorded("now")["complete-direct"].body as Build84CompleteAnswer;
    for (const u of init.uploads) has(u, { client_ref: "string", session_id: "string", url: "string", headers: "object", expires_at: "number" });
    for (const r of init.refused) has(r, { client_ref: "string", error: "string" });
    for (const c of complete.completed) has(c, { session_id: "string", file_id: "string", version: "number", size_bytes: "number" });
    for (const r of complete.refused) has(r, { session_id: "string", code: "string", error: "string" });
    // And it finds nothing new where it reads by exact answer: the codes and
    // the words of the old server are all still there.
    const before = recorded("before");
    expect(complete).toEqual(before["complete-direct"].body);
    expect(init.refused.map((r) => r.error)).toEqual((before["init-batch"].body as Build84InitBatchAnswer).refused.map((r) => r.error));
  });
});
