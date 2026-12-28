const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({
  apiRequest: (...a: unknown[]) => mockApiRequest(...a),
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    retryAfterS?: number;
    constructor(message: string, status: number, code?: string, retryAfterS?: number) {
      super(message);
      this.status = status;
      this.code = code;
      this.retryAfterS = retryAfterS;
    }
  },
}));

import { initBatch, completeDirect, DirectUnavailableError, isInitBatchOutage, WritesPausedError, isWritesPaused, writesPausedRetryAfterS, WRITES_PAUSED_MARKER } from "./directApi";
import { ApiError } from "@/api";

beforeEach(() => mockApiRequest.mockReset());

describe("initBatch", () => {
  it("posts the entries and returns uploads + refusals", async () => {
    mockApiRequest.mockResolvedValueOnce({
      ok: true,
      uploads: [{ client_ref: "a", session_id: "upl_1", url: "u", headers: {}, expires_at: 1 }],
      refused: [],
    });
    const out = await initBatch("w1", [
      { client_ref: "a", file_name: "a.jpg", file_size: 1, mime_type: "image/jpeg", folder_id: null },
    ]);
    expect(mockApiRequest).toHaveBeenCalledWith("/api/upload/init-batch", {
      method: "POST",
      body: { workspace_id: "w1", files: [expect.objectContaining({ client_ref: "a" })] },
    });
    expect(out.uploads[0].session_id).toBe("upl_1");
  });

  it("passes an abort signal through to the request, and sends none when not given", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, uploads: [], refused: [] });
    const controller = new AbortController();
    await initBatch("w1", [], { signal: controller.signal });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/upload/init-batch", expect.objectContaining({ signal: controller.signal }));
    await initBatch("w1", []);
    expect(mockApiRequest.mock.calls[1][1]).not.toHaveProperty("signal");
  });

  it("slices the entry list to the 200 batch cap", async () => {
    mockApiRequest.mockResolvedValueOnce({ ok: true, uploads: [], refused: [] });
    const files = Array.from({ length: 250 }, (_, i) => ({
      client_ref: `c${i}`,
      file_name: "a.jpg",
      file_size: 1,
      mime_type: "image/jpeg",
      folder_id: null,
    }));
    await initBatch("w1", files);
    const [, opts] = mockApiRequest.mock.calls[0] as [string, { body: { files: unknown[] } }];
    expect(opts.body.files).toHaveLength(200);
  });

  it("turns direct_unavailable into a typed error the transport can fall back on", async () => {
    mockApiRequest.mockRejectedValueOnce(
      new ApiError("Direct upload is not available for this workspace", 400, "direct_unavailable"),
    );
    await expect(initBatch("w1", [])).rejects.toBeInstanceOf(DirectUnavailableError);
  });

  it("does not mask a different ApiError as direct-unavailable", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("Network request failed", 0));
    await expect(initBatch("w1", [])).rejects.not.toBeInstanceOf(DirectUnavailableError);
  });

  // An app build whose API has not caught up with it (a TestFlight round
  // against an older deployment, a rollback) gets a 404 for the route itself.
  // Without this the transport read it as a per-asset failure and burned an
  // attempt on every photo in the library against an endpoint that was never
  // going to answer.
  it("treats a 404 as direct-unavailable, so the transport falls back instead of retrying", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("Not found", 404));
    await expect(initBatch("w1", [])).rejects.toBeInstanceOf(DirectUnavailableError);
  });
});

describe("isInitBatchOutage", () => {
  it("counts a 5xx and a network failure, but not a refusal or a fallback verdict", () => {
    expect(isInitBatchOutage(new ApiError("Server error", 503))).toBe(true);
    expect(isInitBatchOutage(new ApiError("Network request failed", 0))).toBe(true);
    expect(isInitBatchOutage(new TypeError("fetch blew up"))).toBe(true);
    expect(isInitBatchOutage(new ApiError("Bad request", 400, "bad_input"))).toBe(false);
    expect(isInitBatchOutage(new DirectUnavailableError())).toBe(false);
  });

  // A planned pause of writes is answered 503 with a time. Counting it as an
  // outage parked the workspace on the in-process path for the whole process.
  it("does not count a paused-writes 503, whichever way the server marks it", () => {
    expect(isInitBatchOutage(new ApiError("Service temporarily unavailable", 503, "writes_paused"))).toBe(false);
    expect(isInitBatchOutage(new ApiError(`refused: ${WRITES_PAUSED_MARKER}`, 503))).toBe(false);
    expect(isInitBatchOutage(new ApiError("Service temporarily unavailable", 503, undefined, 60))).toBe(false);
    expect(isInitBatchOutage(new WritesPausedError(60))).toBe(false);
    // A 503 that says nothing about a time is still an outage.
    expect(isInitBatchOutage(new ApiError("Service temporarily unavailable", 503))).toBe(true);
    // Retry-After on a 429 is rate limiting, not a pause.
    expect(isWritesPaused(new ApiError("Too many requests", 429, undefined, 4))).toBe(false);
  });
});

describe("writes paused", () => {
  it("initBatch turns a paused-writes 503 into a WritesPausedError carrying the server's Retry-After", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("Service temporarily unavailable", 503, "writes_paused", 90));
    const err = await initBatch("w1", []).catch((e) => e);
    expect(err).toBeInstanceOf(WritesPausedError);
    expect(err.retryAfterS).toBe(90);
  });

  it("falls back to the server's usual pause length when no Retry-After came", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError(`refused: ${WRITES_PAUSED_MARKER}`, 503));
    const err = await initBatch("w1", []).catch((e) => e);
    expect(err).toBeInstanceOf(WritesPausedError);
    expect(err.retryAfterS).toBe(60);
    expect(writesPausedRetryAfterS(new ApiError("x", 503, "writes_paused"))).toBe(60);
    expect(writesPausedRetryAfterS(new ApiError("x", 503, "writes_paused", 15))).toBe(15);
  });

  it("leaves an ordinary 503 as the ApiError it was", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("Server error", 503));
    const err = await initBatch("w1", []).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(WritesPausedError);
  });
});

describe("completeDirect", () => {
  it("posts up to 200 sessions per call and concatenates the answers", async () => {
    mockApiRequest.mockResolvedValueOnce({
      ok: true,
      completed: [{ session_id: "s1", file_id: "f1", version: 1, size_bytes: 1 }],
      refused: [],
    });
    mockApiRequest.mockResolvedValueOnce({
      ok: true,
      completed: [],
      refused: [{ session_id: "s201", code: "not_uploaded", error: "x" }],
    });
    const entries = Array.from({ length: 201 }, (_, i) => ({ session_id: `s${i + 1}` }));
    const out = await completeDirect(entries);
    expect(mockApiRequest).toHaveBeenCalledTimes(2);
    expect(out.completed).toHaveLength(1);
    expect(out.refused[0].session_id).toBe("s201");
  });

  it("hands on a session the server had already finished as the success it is", async () => {
    const entry = { session_id: "s1", file_id: "f1", version: 1, size_bytes: 1, already_completed: true };
    mockApiRequest.mockResolvedValueOnce({ ok: true, completed: [entry], refused: [] });
    await expect(completeDirect([{ session_id: "s1" }])).resolves.toEqual({ completed: [entry], refused: [] });
  });

  it("sends exactly one request when at or under the cap", async () => {
    mockApiRequest.mockResolvedValueOnce({ ok: true, completed: [], refused: [] });
    const entries = Array.from({ length: 200 }, (_, i) => ({ session_id: `s${i + 1}` }));
    await completeDirect(entries);
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
  });
});
