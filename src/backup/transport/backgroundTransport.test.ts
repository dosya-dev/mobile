// Every mock is built INSIDE its factory: `import` statements hoist above the
// const declarations, so a factory that closes over an outer object would read
// it before its initializer ran. The handles below are taken back out with
// jest.requireMock once the mocked modules exist.
jest.mock("../../../modules/dosya-background-upload", () => {
  // The real helpers (stageAssets, readFinishedJobs, ackFinishedJobs) run
  // over a fake native side; only the module lookup is replaced.
  const actual = jest.requireActual("../../../modules/dosya-background-upload");
  const n = {
    stage: jest.fn(), enqueue: jest.fn(async () => {}), pending: jest.fn(async () => [] as unknown[]), drain: jest.fn(async () => [] as unknown[]),
    cancel: jest.fn(async () => {}), stagingUsage: jest.fn(async () => ({ bytes: 0, files: 0 })), removeStaged: jest.fn(async () => {}),
    sweepStaging: jest.fn(async () => {}), addListener: jest.fn(() => ({ remove() {} })),
  };
  return { ...actual, __native: n, backgroundUploadNative: () => n };
});
jest.mock("../ledger", () => ({
  listPlannable: jest.fn(async () => [] as unknown[]), markQueued: jest.fn(async () => {}), setStatus: jest.fn(async () => {}),
  getByJobIds: jest.fn(async () => [] as unknown[]), requeueToPending: jest.fn(async () => {}), upsertAsset: jest.fn(async () => {}),
  retireExhausted: jest.fn(async () => 0),
  markPairChecked: jest.fn(async () => {}), getAssetsBulk: jest.fn(async () => new Map()), listByStatus: jest.fn(async () => [] as unknown[]),
  bumpAttempts: jest.fn(async () => {}), distinctWorkspaceIds: jest.fn(async () => [] as string[]),
  listUploadedUnpaired: jest.fn(async () => [] as unknown[]),
  isLedgerShared: jest.fn(async () => false), leaseRows: jest.fn(async (_ws: string, ids: string[]) => ids), releaseLeases: jest.fn(async () => 0),
  setStagedPath: jest.fn(async () => {}), listPendingStagedPaths: jest.fn(async () => [] as string[]), setNeedsDownload: jest.fn(async () => {}),
}));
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
jest.mock("../directApi", () => {
  // The error classes and the paused-writes readers are the real ones; the
  // two network calls are driven by the specs.
  const actual = jest.requireActual("../directApi");
  return {
    ...actual,
    initBatch: jest.fn(), completeDirect: jest.fn(),
    // The real one reads ApiError.status; the specs drive it directly.
    isInitBatchOutage: jest.fn(() => true),
  };
});
jest.mock("../fingerprint", () => ({ computeFingerprint: jest.fn(async (uri: string) => `fp:${uri}`) }));
jest.mock("../api", () => ({ checkFingerprints: jest.fn(async () => ({})), resignDirect: jest.fn(async () => ({ uploads: [], refused: [] })) }));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
jest.mock("../folders", () => ({ resolveBackupFolder: jest.fn(async () => "fld_1"), forgetFolderIfGone: async () => {} }));
jest.mock("../livePhoto", () => ({
  livePhotoLedgerId: (id: string) => `${id}#video`,
  isLivePhotoLedgerId: (id: string) => id.endsWith("#video"),
  resolvePairedVideo: jest.fn(async () => null),
}));
jest.mock("../cleanup", () => ({ queueDeleteAfterBackup: jest.fn() }));
jest.mock("../scanner", () => ({ hasPhotoAccess: jest.fn(async () => true) }));
jest.mock("@/upload/controller", () => ({ isFatalUploadError: (m: string, code?: string) => code === "quota_exceeded" || /storage limit/i.test(m) }));

import {
  queueNextBatch, settleFinishedJobs, cancelQueuedJobs, reconcileQueuedRows, clearBackgroundUploads,
  backgroundTransportAvailable, sweepStagedOrphans, releaseStagedLarge, stageTimingMs, hasUnsettledResults, __resetTransportState,
} from "./backgroundTransport";
import { registerBackupUpload, __resetBackupCompletion } from "../completion";
import { useUploadStore } from "@/upload/store";
import { useUploadBlock } from "@/upload/uploadBlock";
import { usePacing } from "@/upload/pacing";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "../settings";
import { checkFingerprints, resignDirect } from "../api";
import { hasPhotoAccess } from "../scanner";
import { queueDeleteAfterBackup } from "../cleanup";
import { DirectUnavailableError, WritesPausedError } from "../directApi";
import { ApiError } from "@/api";

type Fns = Record<string, jest.Mock>;
const native = (jest.requireMock("../../../modules/dosya-background-upload") as { __native: Fns }).__native;
const ledger = jest.requireMock("../ledger") as Fns;
const api = jest.requireMock("../directApi") as Fns;

/** The planner's `requeueToPending` options for an uncharged wait. */
const waiting = (reason: string, until: number | null = null) => ({ charge: false, reason, until, code: reason });
/** A bounded window: a staging deadline 20 s out, the window itself 8 s later. */
const bounded = (now: number, stagingMs = 20_000) => ({ deadlineMs: now + stagingMs, hardEndMs: now + stagingMs + 8_000 });

/** A plannable ledger row, with only the fields the transport reads. */
function row(localId: string, filename: string, createdAt: number) {
  return { workspace_id: "w1", local_id: localId, filename, created_at: createdAt, attempts: 0 };
}
/** A row the transport reads back for a job it queued. */
function queuedRow(localId: string, jobId: string, stagedPath: string | null, extra: Record<string, unknown> = {}) {
  return {
    workspace_id: "w1", local_id: localId, job_id: jobId, session_id: jobId,
    staged_path: stagedPath, fingerprint: null, created_at: 1, status: "queued", ...extra,
  };
}

describe("exhausted rows are retired before a batch is planned", () => {
  it("calls retireExhausted with the attempt cap, before listPlannable", async () => {
    // A pending row at the cap would otherwise sit invisible forever: not
    // plannable, not in the Failed list. Retiring it first is what makes it
    // show up where the user can retry it.
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.retireExhausted).toHaveBeenCalledWith("w1", 5);
    const retiredAt = ledger.retireExhausted.mock.invocationCallOrder[0];
    const plannedAt = ledger.listPlannable.mock.invocationCallOrder[0];
    expect(retiredAt).toBeLessThan(plannedAt);
  });
});

/** A batch whose enqueue is held open: the ledger rows are written (markQueued
 * runs first, deliberately) and iOS has not been given the jobs yet - the one
 * window in which a queued row legitimately has no native job, and the one in
 * which a staged copy has no row that can name it. */
function batchStuckAtEnqueue(): { reachedEnqueue: Promise<void>; release: () => void; planning: Promise<unknown> } {
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const reachedEnqueue = new Promise<void>((r) => { reached = r; });
  ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
  native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
  api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "a", session_id: "j9", url: "https://r2/a", headers: {}, expires_at: 1 }], refused: [] });
  native.enqueue.mockImplementationOnce(async () => { reached(); await gate; });
  return { reachedEnqueue, release, planning: queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetTransportState();
  useUploadBlock.setState({ reason: null });
  useWorkspaceStore.setState({ activeId: "w1", hydrated: true } as never);
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, wifiOnly: true }, hydrated: true });
  // Default for the SECOND (paired-video) stage call of every batch: nothing
  // paired. Tests that care queue their own `mockResolvedValueOnce`s.
  native.stage.mockReset();
  native.stage.mockResolvedValue({ staged: [], failed: [] });
  native.stagingUsage.mockResolvedValue({ bytes: 0, files: 0 });
  // Reset, not clear: a `mockResolvedValueOnce` a test queued but the code
  // under test did not consume would otherwise answer the NEXT test's first
  // pending() call - and a leaked "this job is live" is exactly what makes a
  // reconcile spec pass against code that never looks.
  native.pending.mockReset();
  native.pending.mockResolvedValue([]);
  // The same for every other once-queue a spec fills: a spec that fails
  // part-way must not hand its leftovers to the next one.
  for (const fn of [ledger.listPlannable, ledger.listByStatus, ledger.getByJobIds, ledger.listUploadedUnpaired, ledger.listPendingStagedPaths, native.drain]) {
    fn.mockReset();
    fn.mockResolvedValue([]);
  }
  api.initBatch.mockReset();
  api.completeDirect.mockReset();
  // Nothing arrived, unless a spec says it did.
  api.completeDirect.mockImplementation(async (entries: { session_id: string }[]) => ({
    completed: [], refused: entries.map((e) => ({ session_id: e.session_id, code: "not_uploaded", error: "No object" })),
  }));
  (checkFingerprints as jest.Mock).mockReset();
  (checkFingerprints as jest.Mock).mockResolvedValue({});
  (resignDirect as jest.Mock).mockReset();
  (resignDirect as jest.Mock).mockResolvedValue({ uploads: [], refused: [] });
  ledger.getAssetsBulk.mockReset();
  ledger.getAssetsBulk.mockResolvedValue(new Map());
  api.isInitBatchOutage.mockReturnValue(true);
  (hasPhotoAccess as jest.Mock).mockResolvedValue(true);
});

/** A Date.now() the spec drives by hand, so a spec can close the relaunch
 * window part-way through a batch without waiting for real time. */
function fakeClock(): { now: () => number; advance: (ms: number) => void; restore: () => void } {
  const spy = jest.spyOn(Date, "now");
  let t = 1_700_000_000_000;
  spy.mockImplementation(() => t);
  return { now: () => t, advance: (ms) => { t += ms; }, restore: () => spy.mockRestore() };
}

/** One batch whose init-batch call fails, swallowed the way the orchestrator's
 * loop swallows it. */
async function batchWithFailingInit(error: Error): Promise<void> {
  ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
  native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
  api.initBatch.mockRejectedValueOnce(error);
  await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY }).catch(() => {});
}

describe("queueNextBatch", () => {
  it("stages plannable rows, dedups by fingerprint, opens sessions and enqueues one job per file", async () => {
    ledger.listPlannable.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "a", filename: "a.heic", created_at: 10, attempts: 0 },
      { workspace_id: "w1", local_id: "b", filename: "b.heic", created_at: 11, attempts: 0 },
    ]);
    native.stage.mockResolvedValueOnce({
      staged: [
        { localId: "a", kind: "original", path: "/s/a.heic", size: 100, filename: "a.heic", mime: "image/heic" },
        { localId: "b", kind: "original", path: "/s/b.heic", size: 200, filename: "b.heic", mime: "image/heic" },
      ], failed: [],
    });
    (checkFingerprints as jest.Mock).mockResolvedValueOnce({ "fp:/s/b.heic": "file_existing" });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "a", session_id: "upl_a", url: "https://r2/a", headers: { "Content-Type": "image/heic" }, expires_at: 1 }], refused: [] });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(out).toMatchObject({ queued: 1, deduped: 1, unreadable: 0, skippedLarge: 0, large: [] });
    // `size` rides along: the seeded row carries 0 until something learns the
    // real byte count, and a deduped row is never queued (where markQueued
    // would have written it).
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "b", "uploaded", { remoteFileId: "file_existing", fingerprint: "fp:/s/b.heic", size: 200 });
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/b.heic"]);
    expect(api.initBatch).toHaveBeenCalledWith("w1", [{ client_ref: "a", file_name: "a.heic", file_size: 100, mime_type: "image/heic", folder_id: "fld_1" }]);
    expect(native.enqueue).toHaveBeenCalledWith([{ jobId: "upl_a", path: "/s/a.heic", url: "https://r2/a", headers: { "Content-Type": "image/heic" } }], false);
    // `expiresAt` is the link's life, so a job deferred past it is re-signed
    // or re-opened rather than failing with a 403.
    expect(ledger.markQueued).toHaveBeenCalledWith("w1", "a", { sessionId: "upl_a", jobId: "upl_a", stagedPath: "/s/a.heic", fingerprint: "fp:/s/a.heic", size: 100, expiresAt: 1, contentType: "image/heic" });
    // The row has to exist before iOS can finish the job: a drained result
    // with no `queued` row is ignored for good.
    expect(ledger.markQueued.mock.invocationCallOrder[0]).toBeLessThan(native.enqueue.mock.invocationCallOrder[0]);
  });

  it("plans a paired-video row as a pairedVideo staging request, not as a library asset", async () => {
    ledger.listPlannable.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "p#video", filename: "p.MOV", created_at: 20, attempts: 1 },
    ]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "p", kind: "pairedVideo", path: "/s/p.mov", size: 400, filename: "p.MOV", mime: "video/quicktime" }], failed: [] });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "p#video", session_id: "upl_pv", url: "https://r2/pv", headers: {}, expires_at: 1 }], refused: [] });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(native.stage).toHaveBeenCalledTimes(1);
    expect(native.stage).toHaveBeenCalledWith([{ localId: "p", kind: "pairedVideo" }]);
    expect(api.initBatch).toHaveBeenCalledWith("w1", [{ client_ref: "p#video", file_name: "p.MOV", file_size: 400, mime_type: "video/quicktime", folder_id: "fld_1" }]);
    expect(ledger.markQueued).toHaveBeenCalledWith("w1", "p#video", { sessionId: "upl_pv", jobId: "upl_pv", stagedPath: "/s/p.mov", fingerprint: "fp:/s/p.mov", size: 400, expiresAt: 1, contentType: null });
    expect(out.queued).toBe(1);
  });

  it("hands an ordinary phone video (60 MB) to iOS as a background job, not to the in-process path", async () => {
    // The in-process uploader only runs while the app is open; a video sent
    // there waited for the next app visit.
    ledger.listPlannable.mockResolvedValueOnce([{ workspace_id: "w1", local_id: "v", filename: "v.mov", created_at: 1, attempts: 0 }]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "v", kind: "original", path: "/s/v.mov", size: 60 * 1024 * 1024, filename: "v.mov", mime: "video/quicktime" }], failed: [] });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "v", session_id: "upl_v", url: "https://r2/v", headers: {}, expires_at: 1 }], refused: [] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(out.large).toEqual([]);
    expect(out.queued).toBe(1);
    expect(api.initBatch).toHaveBeenCalledWith("w1", [expect.objectContaining({ client_ref: "v", file_size: 60 * 1024 * 1024 })]);
  });

  it("plans around videos while the video slot is full (six files), and normally otherwise", async () => {
    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 6, bigFiles: 6, bigBytes: 900 * 1024 * 1024 });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", expect.any(Number), 5, { excludeVideos: true });
    // Five big files leave a slot: videos are planned.
    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 5, bigFiles: 5, bigBytes: 900 * 1024 * 1024 });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", expect.any(Number), 5, { excludeVideos: false });
    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 1, bigFiles: 1, bigBytes: 2 * 1024 * 1024 * 1024 });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", expect.any(Number), 5, { excludeVideos: true });
    // An older binary reports no slot at all.
    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 0 });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", expect.any(Number), 5, { excludeVideos: false });
  });

  it("lets photos past a video that is waiting for the video slot: busy neither halts the batch nor charges a try", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("v", "v.mov", 1), row("p", "p.jpg", 2)]);
    native.stage.mockResolvedValueOnce({
      staged: [{ localId: "p", kind: "original", path: "/s/p.jpg", size: 10, filename: "p.jpg", mime: "image/jpeg" }],
      failed: [{ localId: "v", kind: "original", reason: "busy" }],
    });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "p", session_id: "upl_p", url: "https://r2/p", headers: {}, expires_at: 1 }], refused: [] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(out.queued).toBe(1);
    expect(out.unreadable).toBe(0);
    expect(ledger.bumpAttempts).not.toHaveBeenCalled();
    expect(ledger.setStatus).not.toHaveBeenCalledWith("w1", "v", expect.anything(), expect.anything());
  });

  it("routes a staged file over 4 GiB to the caller's large-file path instead of a job", async () => {
    ledger.listPlannable.mockResolvedValueOnce([{ workspace_id: "w1", local_id: "v", filename: "v.mov", created_at: 1, attempts: 0 }]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "v", kind: "original", path: "/s/v.mov", size: 5 * 1024 * 1024 * 1024, filename: "v.mov", mime: "video/quicktime" }], failed: [] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    // `mime` rides along: the caller uploads with the type the native export
    // reported rather than guessing from the filename.
    expect(out.large).toEqual([{ localId: "v", path: "/s/v.mov", size: 5 * 1024 * 1024 * 1024, filename: "v.mov", mime: "video/quicktime", createdAt: 1 }]);
    expect(api.initBatch).not.toHaveBeenCalled();
  });

  it("records unreadable and empty stagings on the ledger and a fatal refusal on the block", async () => {
    ledger.listPlannable.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "x", filename: "x.jpg", created_at: 1, attempts: 0 },
      { workspace_id: "w1", local_id: "y", filename: "y.jpg", created_at: 2, attempts: 0 },
    ]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "y", kind: "original", path: "/s/y.jpg", size: 1, filename: "y.jpg", mime: "image/jpeg" }], failed: [{ localId: "x", kind: "original", reason: "empty" }] });
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [{ client_ref: "y", error: "You've used 10 GB of 10 GB across all your workspaces.", code: "quota_exceeded" }] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(out.unreadable).toBe(1);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "x", "error", { lastError: "This file is empty on this device", incAttempts: true });
    expect(useUploadBlock.getState().reason).toMatch(/10 GB of 10 GB/);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/y.jpg"]);
  });

  /**
   * Before this, an unreadable staging cost the row nothing: it stayed pending
   * with attempts 0, so the very next batch planned it again, and once enough
   * of them accumulated every batch was full of rows that could never be
   * staged - `queued: 0`, and the orchestrator's loop stopped for good.
   */
  it("charges an attempt for an unreadable asset, leaving it pending so a later batch retries it", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("x", "x.jpg", 1), row("p#video", "p.MOV", 2)]);
    native.stage.mockResolvedValueOnce({
      staged: [],
      failed: [{ localId: "x", kind: "original", reason: "unreadable" }, { localId: "p", kind: "pairedVideo", reason: "unreadable" }],
    });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(out.unreadable).toBe(2);
    expect(ledger.bumpAttempts).toHaveBeenCalledWith("w1", "x", "Could not read this item from the library", "unreadable");
    // A paired-video row being retried on its own is charged under its own key.
    expect(ledger.bumpAttempts).toHaveBeenCalledWith("w1", "p#video", "Could not read this item from the library", "unreadable");
    // Pending, not error: listPlannable only ever returns pending rows, so an
    // `error` here would take the asset out of the queue on its first miss.
    expect(ledger.setStatus).not.toHaveBeenCalled();
  });

  it("does not charge an attempt when staging stopped for budget or device space", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [], failed: [{ localId: "a", kind: "original", reason: "budget" }] });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.bumpAttempts).not.toHaveBeenCalled();
  });

  it("records the staged size on the rows it will never queue: over the cap and refused", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_SETTINGS.filters, maxBytes: 50 } }, hydrated: true });
    ledger.listPlannable.mockResolvedValueOnce([row("big", "big.jpg", 1), row("bad", "bad.jpg", 2)]);
    native.stage.mockResolvedValueOnce({
      staged: [
        { localId: "big", kind: "original", path: "/s/big.jpg", size: 900, filename: "big.jpg", mime: "image/jpeg" },
        { localId: "bad", kind: "original", path: "/s/bad.jpg", size: 33, filename: "bad.jpg", mime: "image/jpeg" },
      ], failed: [],
    });
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [{ client_ref: "bad", error: "nope", code: "x" }] });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(out.skippedLarge).toBe(1);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "big", "skipped_large", { lastError: "Larger than your 50 byte limit", size: 900 });
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "bad", "error", { lastError: "nope", errorCode: "x", incAttempts: true, size: 33 });
  });

  it("stops staging once the deadline has passed", async () => {
    const out = await queueNextBatch("w1", { deadlineMs: Date.now() - 1 });
    // Not even listed: there is no time to stage anything that comes back.
    expect(ledger.listPlannable).not.toHaveBeenCalled();
    expect(native.stage).not.toHaveBeenCalled();
    expect(out.exhausted).toBe(false);
  });

  /**
   * The deadline used to end the whole batch: a window that closed during
   * staging threw away every export it had just paid for and queued nothing,
   * so a relaunch chain that staged twelve files a cycle never moved a byte.
   * Now what is staged goes out: one init-batch, bounded by the window's hard
   * end rather than the staging deadline, and nothing is dropped.
   */
  it("queues what it staged with one init-batch when the window closed during staging, dropping nothing", async () => {
    const clock = fakeClock();
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockImplementationOnce(async () => {
        clock.advance(30_000);
        return { staged: [{ localId: "a", kind: "original", path: "/s/a.jpg", size: 10, filename: "a.jpg", mime: "image/jpeg", elapsedMs: 900 }], failed: [] };
      });
      api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "a", session_id: "upl_a", url: "https://r2/a", headers: {}, expires_at: 1 }], refused: [] });

      const out = await queueNextBatch("w1", bounded(clock.now()));

      // The dedup check is never skipped: the server does not dedup at
      // completion, so an unchecked file can become a second copy.
      expect(checkFingerprints).toHaveBeenCalledWith("w1", ["fp:/s/a.jpg"], { signal: expect.any(AbortSignal) });
      expect(api.initBatch).toHaveBeenCalledTimes(1);
      expect(native.enqueue).toHaveBeenCalledTimes(1);
      expect(native.removeStaged).not.toHaveBeenCalled();
      expect(out.queued).toBe(1);
      // The motion-half probe waits for a window with time: nothing more was
      // asked of the native side once the clock had run out.
      expect(native.stage).toHaveBeenCalledTimes(1);
    } finally {
      clock.restore();
    }
  });

  /**
   * When the dedup check cannot finish inside the window, the staged copies
   * are not thrown away and they are not queued blind either: they stay on
   * their pending rows, which the next window plans first at no staging
   * cost (the native side reuses a copy that is still there).
   */
  it("keeps the staged copies on their pending rows and queues nothing from that set when the dedup check cannot finish", async () => {
    const clock = fakeClock();
    native.relaunchWindowOpenedAt = jest.fn(async () => clock.now());
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1), row("b", "b.jpg", 2)]);
      native.stage.mockResolvedValueOnce({
        staged: [
          { localId: "a", kind: "original", path: "/s/a.jpg", size: 10, filename: "a.jpg", mime: "image/jpeg", elapsedMs: 500 },
          { localId: "b", kind: "original", path: "/s/b.jpg", size: 10, filename: "b.jpg", mime: "image/jpeg", elapsedMs: 500 },
        ], failed: [],
      });
      (checkFingerprints as jest.Mock).mockImplementationOnce(async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); });

      const out = await queueNextBatch("w1", bounded(clock.now()));

      expect(api.initBatch).not.toHaveBeenCalled();
      expect(ledger.markQueued).not.toHaveBeenCalled();
      expect(native.removeStaged).not.toHaveBeenCalled();
      expect(ledger.setStagedPath).toHaveBeenCalledWith("w1", "a", "/s/a.jpg");
      expect(ledger.setStagedPath).toHaveBeenCalledWith("w1", "b", "/s/b.jpg");
      expect(out).toMatchObject({ queued: 0, exhausted: false });

      // Next window: the rows come back first with their paths. The native
      // side answers at once (elapsedMs 0: nothing was exported), and the
      // files go out.
      ledger.listPlannable.mockResolvedValueOnce([
        { ...row("a", "a.jpg", 1), staged_path: "/s/a.jpg" }, { ...row("b", "b.jpg", 2), staged_path: "/s/b.jpg" },
      ]);
      native.stage.mockResolvedValueOnce({
        staged: [
          { localId: "a", kind: "original", path: "/s/a.jpg", size: 10, filename: "a.jpg", mime: "image/jpeg", elapsedMs: 0 },
          { localId: "b", kind: "original", path: "/s/b.jpg", size: 10, filename: "b.jpg", mime: "image/jpeg", elapsedMs: 0 },
        ], failed: [],
      });
      api.initBatch.mockResolvedValueOnce({
        uploads: [
          { client_ref: "a", session_id: "ua", url: "https://r2/a", headers: {}, expires_at: 1 },
          { client_ref: "b", session_id: "ub", url: "https://r2/b", headers: {}, expires_at: 1 },
        ], refused: [],
      });
      const next = await queueNextBatch("w1", bounded(clock.now()));
      expect(next.queued).toBe(2);
      // A reused copy says nothing about export speed: only the two real
      // exports of the first window moved the figure.
      expect(stageTimingMs().photoMs).toBe(Math.round(Math.round(800 * 0.7 + 500 * 0.3) * 0.7 + 500 * 0.3));
    } finally {
      delete (native as Record<string, unknown>).relaunchWindowOpenedAt;
      clock.restore();
    }
  });

  it("stops between init-batch slices when the window closes, keeping the slice already handed over and the rest on their rows", async () => {
    const clock = fakeClock();
    try {
      // 201 entries: two slices, since one init-batch call carries at most
      // 200. All carried from an earlier window, so they cost no staging time
      // and all fit the budget.
      const ids = Array.from({ length: 201 }, (_, i) => `v${String(i).padStart(3, "0")}`);
      ledger.listPlannable.mockResolvedValueOnce(ids.map((id) => ({ ...row(id, `${id}.mov`, 1), staged_path: `/s/${id}` })));
      native.stage.mockImplementation(async (reqs: { localId: string; kind: string }[]) => ({
        // Videos, so no paired-video probe rides along.
        staged: reqs.map((r) => ({ localId: r.localId, kind: r.kind, path: `/s/${r.localId}`, size: 10, filename: `${r.localId}.mov`, mime: "video/quicktime", elapsedMs: 0 })),
        failed: [],
      }));
      api.initBatch.mockImplementationOnce(async (_ws: string, slice: { client_ref: string }[]) => {
        clock.advance(30_000);
        return { uploads: slice.map((e) => ({ client_ref: e.client_ref, session_id: `u_${e.client_ref}`, url: "https://r2/x", headers: {}, expires_at: 1 })), refused: [] };
      });

      const out = await queueNextBatch("w1", bounded(clock.now()));

      expect(api.initBatch).toHaveBeenCalledTimes(1);
      expect(out.queued).toBe(200);
      expect(out.exhausted).toBe(false);
      // The leftover entry never got a session: its copy stays on its row for
      // the next window instead of being exported again.
      expect(ledger.setStagedPath).toHaveBeenCalledWith("w1", "v200", "/s/v200");
      expect(native.removeStaged).not.toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  it("stages nothing at all without photo access", async () => {
    (hasPhotoAccess as jest.Mock).mockResolvedValue(false);
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).not.toHaveBeenCalled();
    expect(native.stage).not.toHaveBeenCalled();
    expect(out).toEqual({ queued: 0, deduped: 0, unreadable: 0, skippedLarge: 0, large: [], exhausted: false });
  });

  it("stages a Live Photo's paired video in a second call, as its own row, entry and job", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("p", "p.heic", 20)]);
    native.stage
      .mockResolvedValueOnce({ staged: [{ localId: "p", kind: "original", path: "/s/p.heic", size: 100, filename: "p.heic", mime: "image/heic" }], failed: [] })
      .mockResolvedValueOnce({ staged: [{ localId: "p", kind: "pairedVideo", path: "/s/p.mov", size: 400, filename: "p.MOV", mime: "video/quicktime" }], failed: [] });
    api.initBatch
      .mockResolvedValueOnce({ uploads: [{ client_ref: "p", session_id: "upl_p", url: "https://r2/p", headers: {}, expires_at: 1 }], refused: [] })
      .mockResolvedValueOnce({ uploads: [{ client_ref: "p#video", session_id: "upl_pv", url: "https://r2/pv", headers: {}, expires_at: 1 }], refused: [] });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(native.stage).toHaveBeenNthCalledWith(1, [{ localId: "p", kind: "original" }]);
    expect(native.stage).toHaveBeenNthCalledWith(2, [{ localId: "p", kind: "pairedVideo" }]);
    expect(ledger.upsertAsset).toHaveBeenCalledWith({ workspace_id: "w1", local_id: "p#video", filename: "p.MOV", size: 400, created_at: 20 });
    expect(ledger.markPairChecked).toHaveBeenCalledWith("w1", "p");
    // The still goes out first, in its own init-batch; the motion half is
    // probed afterwards and follows in a second one, so a window that runs
    // out mid-probe still has the photo queued.
    expect(api.initBatch).toHaveBeenNthCalledWith(1, "w1", [{ client_ref: "p", file_name: "p.heic", file_size: 100, mime_type: "image/heic", folder_id: "fld_1" }]);
    expect(api.initBatch).toHaveBeenNthCalledWith(2, "w1", [{ client_ref: "p#video", file_name: "p.MOV", file_size: 400, mime_type: "video/quicktime", folder_id: "fld_1" }]);
    expect(native.enqueue.mock.invocationCallOrder[0]).toBeLessThan(native.stage.mock.invocationCallOrder[1]);
    expect(out.queued).toBe(2);
    expect(ledger.markQueued).toHaveBeenCalledWith("w1", "p#video", { sessionId: "upl_pv", jobId: "upl_pv", stagedPath: "/s/p.mov", fingerprint: "fp:/s/p.mov", size: 400, expiresAt: 1, contentType: null });
  });

  it("skips a still whose pair row exists and treats a pair staging failure as not-a-Live-Photo", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("p1", "p1.heic", 1), row("p2", "p2.heic", 2)]);
    native.stage
      .mockResolvedValueOnce({
        staged: [
          { localId: "p1", kind: "original", path: "/s/p1.heic", size: 10, filename: "p1.heic", mime: "image/heic" },
          { localId: "p2", kind: "original", path: "/s/p2.heic", size: 20, filename: "p2.heic", mime: "image/heic" },
        ], failed: [],
      })
      .mockResolvedValueOnce({ staged: [], failed: [{ localId: "p2", kind: "pairedVideo", reason: "unreadable" }] });
    ledger.getAssetsBulk.mockResolvedValueOnce(new Map([["p1#video", { local_id: "p1#video" }]]));
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(native.stage).toHaveBeenNthCalledWith(2, [{ localId: "p2", kind: "pairedVideo" }]);
    expect(out.unreadable).toBe(0);
    expect(ledger.setStatus).not.toHaveBeenCalledWith("w1", "p2", "error", expect.anything());
    expect(ledger.markPairChecked).toHaveBeenCalledWith("w1", "p2");
    expect(ledger.markPairChecked).not.toHaveBeenCalledWith("w1", "p1");
    // Neither opened nor refused: the staged copies must not be left behind.
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/p1.heic", "/s/p2.heic"]);
  });

  it("hands back the outcome when the workspace cannot use direct upload, dropping every staged copy", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("s", "s.jpg", 1), row("v", "v.mov", 2)]);
    native.stage.mockResolvedValueOnce({
      staged: [
        { localId: "s", kind: "original", path: "/s/s.jpg", size: 10, filename: "s.jpg", mime: "image/jpeg" },
        { localId: "v", kind: "original", path: "/s/v.mov", size: 5 * 1024 * 1024 * 1024, filename: "v.mov", mime: "video/quicktime" },
      ], failed: [],
    });
    api.initBatch.mockRejectedValueOnce(new DirectUnavailableError());

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(out.queued).toBe(0);
    // The caller never gets to upload the large one, so its copy goes too.
    expect(out.large).toEqual([]);
    expect(native.removeStaged).toHaveBeenLastCalledWith(["/s/s.jpg", "/s/v.mov"]);
    expect(backgroundTransportAvailable("w1")).toBe(false);
    expect(backgroundTransportAvailable("w2")).toBe(true);
  });

  it("tries the direct path again a day after the server said the workspace cannot use it", async () => {
    const clock = fakeClock();
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("s", "s.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "s", kind: "original", path: "/s/s.jpg", size: 10, filename: "s.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockRejectedValueOnce(new DirectUnavailableError());
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(backgroundTransportAvailable("w1")).toBe(false);
      clock.advance(23 * 60 * 60 * 1000);
      expect(backgroundTransportAvailable("w1")).toBe(false);
      clock.advance(2 * 60 * 60 * 1000);
      expect(backgroundTransportAvailable("w1")).toBe(true);
    } finally {
      clock.restore();
    }
  });

  /**
   * A direct endpoint that is down used to leave backup doing nothing at all:
   * every run staged a batch, failed to open sessions for it, threw the staged
   * copies away and ended - while the in-process uploader, which talks to a
   * different route, would have worked the whole time.
   */
  it("gives up on the direct path for a workspace after three unanswered init-batch calls in a row", async () => {
    await batchWithFailingInit(new Error("Network request failed"));
    expect(backgroundTransportAvailable("w1")).toBe(true);
    await batchWithFailingInit(new Error("Network request failed"));
    expect(backgroundTransportAvailable("w1")).toBe(true);
    await batchWithFailingInit(new Error("Network request failed"));

    // The next runBackup takes the in-process path for this workspace.
    expect(backgroundTransportAvailable("w1")).toBe(false);
    // And only for this one: the outage is counted per workspace.
    expect(backgroundTransportAvailable("w2")).toBe(true);
  });

  it("forgets the strikes after fifteen quiet minutes, and plans again an hour after the third", async () => {
    const clock = fakeClock();
    try {
      await batchWithFailingInit(new Error("Network request failed"));
      await batchWithFailingInit(new Error("Network request failed"));
      // Two strikes, then a quarter of an hour without one: not an outage.
      clock.advance(16 * 60 * 1000);
      await batchWithFailingInit(new Error("Network request failed"));
      expect(backgroundTransportAvailable("w1")).toBe(true);

      await batchWithFailingInit(new Error("Network request failed"));
      await batchWithFailingInit(new Error("Network request failed"));
      expect(backgroundTransportAvailable("w1")).toBe(false);
      // Unavailable for an hour, not for the life of the process.
      clock.advance(59 * 60 * 1000);
      expect(backgroundTransportAvailable("w1")).toBe(false);
      clock.advance(2 * 60 * 1000);
      expect(backgroundTransportAvailable("w1")).toBe(true);
    } finally {
      clock.restore();
    }
  });

  /**
   * A paused-writes answer is not an outage: the server is up and said how
   * long to wait. The workspace holds for exactly that long, no strike is
   * counted, no row is charged, and the exports are kept for when it reopens.
   */
  it("holds the workspace for the server's Retry-After on writes-paused, with no strike and no charge", async () => {
    const clock = fakeClock();
    try {
      // Two real outages first, so a third strike would park the workspace.
      await batchWithFailingInit(new Error("Network request failed"));
      await batchWithFailingInit(new Error("Network request failed"));

      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockRejectedValueOnce(new WritesPausedError(120));
      ledger.setStagedPath.mockClear();

      const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

      expect(out).toMatchObject({ queued: 0, exhausted: true });
      expect(ledger.setStatus).not.toHaveBeenCalled();
      expect(ledger.bumpAttempts).not.toHaveBeenCalled();
      expect(ledger.requeueToPending).not.toHaveBeenCalled();
      expect(ledger.setStagedPath).toHaveBeenCalledWith("w1", "a", "/s/a");
      expect(native.removeStaged).not.toHaveBeenCalled();
      // Not a strike: the workspace is still on the direct path.
      expect(backgroundTransportAvailable("w1")).toBe(true);

      // Held: nothing is planned until the time the server named.
      ledger.listPlannable.mockClear();
      clock.advance(60_000);
      expect(await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY })).toMatchObject({ exhausted: true });
      expect(ledger.listPlannable).not.toHaveBeenCalled();
      clock.advance(61_000);
      ledger.listPlannable.mockResolvedValueOnce([]);
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(ledger.listPlannable).toHaveBeenCalledTimes(1);

      // The two strikes from before the pause are still the only two: one
      // more real outage is what parks the workspace, not the pause.
      await batchWithFailingInit(new Error("Network request failed"));
      expect(backgroundTransportAvailable("w1")).toBe(false);
    } finally {
      clock.restore();
    }
  });

  it("forgets the strikes as soon as one init-batch call is answered", async () => {
    await batchWithFailingInit(new Error("Network request failed"));
    await batchWithFailingInit(new Error("Network request failed"));

    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    await batchWithFailingInit(new Error("Network request failed"));
    expect(backgroundTransportAvailable("w1")).toBe(true);
  });

  it("does not count a refusal the API actually answered", async () => {
    api.isInitBatchOutage.mockReturnValue(false);
    for (let i = 0; i < 4; i += 1) await batchWithFailingInit(new Error("Bad request"));
    expect(backgroundTransportAvailable("w1")).toBe(true);
  });

  it("keeps the exports on their rows when init-batch throws, and removes only what no row can name", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("s", "s.jpg", 1), row("v", "v.mov", 2)]);
    native.stage.mockResolvedValueOnce({
      staged: [
        { localId: "s", kind: "original", path: "/s/s.jpg", size: 10, filename: "s.jpg", mime: "image/jpeg" },
        { localId: "v", kind: "original", path: "/s/v.mov", size: 5 * 1024 * 1024 * 1024, filename: "v.mov", mime: "video/quicktime" },
      ], failed: [],
    });
    api.initBatch.mockRejectedValueOnce(new Error("Network request failed"));

    await expect(queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY })).rejects.toThrow("Network request failed");
    // The endpoint being down says nothing about the photo: its export stays
    // on its pending row for the next batch. The large file was for the
    // caller, who never gets the outcome, so its copy goes.
    expect(ledger.setStagedPath).toHaveBeenCalledWith("w1", "s", "/s/s.jpg");
    expect(native.removeStaged).toHaveBeenLastCalledWith(["/s/v.mov"]);
  });

  it("writes an uncharged wait for an init-batch refusal that says not now, and charges one that names the file", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1), row("b", "b.jpg", 2), row("c", "c.jpg", 3)]);
    native.stage.mockResolvedValueOnce({
      staged: [
        { localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" },
        { localId: "b", kind: "original", path: "/s/b", size: 10, filename: "b.jpg", mime: "image/jpeg" },
        { localId: "c", kind: "original", path: "/s/c", size: 10, filename: "c.jpg", mime: "image/jpeg" },
      ], failed: [],
    });
    api.initBatch.mockResolvedValueOnce({
      uploads: [], refused: [
        { client_ref: "a", error: "Could not start the upload" },
        { client_ref: "b", error: "Storage is temporarily busy - try again in a moment.", code: "busy" },
        { client_ref: "c", error: "Unsupported file", code: "bad_name" },
      ],
    });

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    // A codeless refusal is a fault of ours; `busy` is a pause with the
    // server's default hold. Neither costs the row a try.
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "Could not start the upload", waiting("refusal"));
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", expect.any(String), waiting("busy", expect.any(Number)));
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "c", "error", { lastError: "Unsupported file", errorCode: "bad_name", incAttempts: true, size: 10 });
    expect(ledger.setStatus).not.toHaveBeenCalledWith("w1", "a", expect.anything(), expect.anything());
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a", "/s/b", "/s/c"]);
  });

  it("holds a busy row for the time the server named in the refusal", async () => {
    const clock = fakeClock();
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("b", "b.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "b", kind: "original", path: "/s/b", size: 10, filename: "b.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [{ client_ref: "b", error: "busy", code: "busy", retry_after_s: 5 }] });
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "busy", waiting("busy", clock.now() + 5_000));
    } finally {
      clock.restore();
    }
  });

  it("joins a batch already in flight for the same workspace instead of planning a second one, and hands the joiner no large files", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.mov", 1), row("big", "big.mov", 1)]);
    native.stage.mockResolvedValueOnce({
      staged: [
        { localId: "a", kind: "original", path: "/s/a.mov", size: 10, filename: "a.mov", mime: "video/quicktime" },
        { localId: "big", kind: "original", path: "/s/big.mov", size: 5 * 1024 * 1024 * 1024, filename: "big.mov", mime: "video/quicktime" },
      ], failed: [],
    });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "a", session_id: "u1", url: "https://r2/a", headers: {}, expires_at: 1 }], refused: [] });

    const [first, second] = await Promise.all([
      queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY }),
      queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY }),
    ]);

    expect(first.queued).toBe(1);
    expect(first.large.map((l) => l.path)).toEqual(["/s/big.mov"]);
    // The joiner gets the same counts, but never the staged large files: they
    // belong to the caller that planned them, and uploading one twice in
    // parallel would race two multiparts over a single staged path.
    expect(second).not.toBe(first);
    expect(second).toEqual({ ...first, large: [] });
    expect(ledger.listPlannable).toHaveBeenCalledTimes(1);
    expect(native.stage).toHaveBeenCalledTimes(1);
    // The guard is released once the batch settles.
    ledger.listPlannable.mockResolvedValueOnce([]);
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).toHaveBeenCalledTimes(2);
  });

  it("plans a second workspace's batch independently - the guard is per workspace, not per device", async () => {
    // w1's batch is parked mid-plan; w2 must not be handed w1's outcome.
    let releaseW1 = () => {};
    ledger.listPlannable
      .mockImplementationOnce(async () => {
        await new Promise<void>((r) => { releaseW1 = r; });
        return [row("a", "a.jpg", 1)];
      })
      .mockResolvedValueOnce([]);

    const w1 = queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    const w2 = await queueNextBatch("w2", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.listPlannable).toHaveBeenCalledTimes(2);
    expect(ledger.listPlannable).toHaveBeenLastCalledWith("w2", expect.any(Number), expect.any(Number), { excludeVideos: false });
    expect(w2.exhausted).toBe(true); // w2's own empty ledger, not w1's result
    releaseW1();
    await w1;
  });

  it("is exhausted when the ledger has nothing left and when staging has no room", async () => {
    ledger.listPlannable.mockResolvedValueOnce([]);
    expect((await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY })).exhausted).toBe(true);

    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 200 });
    ledger.listPlannable.mockClear();
    const full = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(full.exhausted).toBe(true);
    expect(ledger.listPlannable).not.toHaveBeenCalled();
  });

  /**
   * A still that is already `uploaded` is invisible to listPlannable, which
   * returns pending rows only - so under the background transport nothing ever
   * asked whether it was a Live Photo, and the motion half of every photo
   * backed up before pairing existed was lost for good.
   */
  it("backfills the paired video of a still that is already backed up, in the same batch", async () => {
    ledger.listPlannable.mockResolvedValueOnce([]);
    ledger.listUploadedUnpaired.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "done", filename: "done.heic", created_at: 30, status: "uploaded", attempts: 0 },
      { workspace_id: "w1", local_id: "plain", filename: "plain.jpg", created_at: 31, status: "uploaded", attempts: 0 },
    ]);
    native.stage.mockResolvedValueOnce({
      staged: [{ localId: "done", kind: "pairedVideo", path: "/s/done.mov", size: 700, filename: "done.MOV", mime: "video/quicktime" }],
      failed: [{ localId: "plain", kind: "pairedVideo", reason: "unreadable" }],
    });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "done#video", session_id: "upl_dv", url: "https://r2/dv", headers: {}, expires_at: 1 }], refused: [] });

    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.listUploadedUnpaired).toHaveBeenCalledWith("w1", 25);
    expect(native.stage).toHaveBeenCalledWith([{ localId: "done", kind: "pairedVideo" }, { localId: "plain", kind: "pairedVideo" }]);
    // Its own row, dated like its still so the two land in the same folder.
    expect(ledger.upsertAsset).toHaveBeenCalledWith({ workspace_id: "w1", local_id: "done#video", filename: "done.MOV", size: 700, created_at: 30 });
    // Routed through the normal path: init-batch entry, job, queued row.
    expect(api.initBatch).toHaveBeenCalledWith("w1", [{ client_ref: "done#video", file_name: "done.MOV", file_size: 700, mime_type: "video/quicktime", folder_id: "fld_1" }]);
    expect(ledger.markQueued).toHaveBeenCalledWith("w1", "done#video", { sessionId: "upl_dv", jobId: "upl_dv", stagedPath: "/s/done.mov", fingerprint: "fp:/s/done.mov", size: 700, expiresAt: 1, contentType: null });
    expect(out.queued).toBe(1);
    // Both probed stills are marked, pair or no pair: a plain photo must not
    // be asked again on every run for the rest of time. And a pair that does
    // not exist is not a failure of the still.
    expect(ledger.markPairChecked).toHaveBeenCalledWith("w1", "done");
    expect(ledger.markPairChecked).toHaveBeenCalledWith("w1", "plain");
    expect(out.unreadable).toBe(0);
  });

  /**
   * A probe that comes back `budget` or `nospace` says the staging directory
   * or the device was full, not that the still has no motion half. Marking
   * it checked lost the pair for good - a checked still is never asked again.
   */
  it("leaves a still unmarked when its probe failed for room, so a later batch asks again", async () => {
    ledger.listPlannable.mockResolvedValueOnce([]);
    ledger.listUploadedUnpaired.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "full", filename: "full.heic", created_at: 30, status: "uploaded", attempts: 0 },
      { workspace_id: "w1", local_id: "dry", filename: "dry.heic", created_at: 31, status: "uploaded", attempts: 0 },
      { workspace_id: "w1", local_id: "plain", filename: "plain.jpg", created_at: 32, status: "uploaded", attempts: 0 },
    ]);
    native.stage.mockResolvedValueOnce({
      staged: [],
      failed: [
        { localId: "full", kind: "pairedVideo", reason: "budget" },
        { localId: "dry", kind: "pairedVideo", reason: "nospace" },
        { localId: "plain", kind: "pairedVideo", reason: "unreadable" },
      ],
    });

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.markPairChecked).not.toHaveBeenCalledWith("w1", "full");
    expect(ledger.markPairChecked).not.toHaveBeenCalledWith("w1", "dry");
    // A still that simply is not a Live Photo is still settled for good.
    expect(ledger.markPairChecked).toHaveBeenCalledWith("w1", "plain");
  });

  it("applies the same rule to the pair probe of a freshly staged still", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("p1", "p1.heic", 1), row("p2", "p2.heic", 2)]);
    native.stage
      .mockResolvedValueOnce({
        staged: [
          { localId: "p1", kind: "original", path: "/s/p1", size: 10, filename: "p1.heic", mime: "image/heic" },
          { localId: "p2", kind: "original", path: "/s/p2", size: 10, filename: "p2.heic", mime: "image/heic" },
        ],
        failed: [],
      })
      // The pair probe: p1's video has no room this time, p2 has no video.
      .mockResolvedValueOnce({
        staged: [],
        failed: [
          { localId: "p1", kind: "pairedVideo", reason: "budget" },
          { localId: "p2", kind: "pairedVideo", reason: "unreadable" },
        ],
      });
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.markPairChecked).not.toHaveBeenCalledWith("w1", "p1");
    expect(ledger.markPairChecked).toHaveBeenCalledWith("w1", "p2");
  });

  it("asks for no more backfill stills than the staging directory has room for", async () => {
    // 200 slots, 198 used: the batch stages 1 original, leaving room for 1 probe.
    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 198 });
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({
      staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }],
      failed: [],
    });
    ledger.listUploadedUnpaired.mockResolvedValueOnce([]);
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.listUploadedUnpaired).toHaveBeenCalledWith("w1", 1);
  });

  it("skips the backfill entirely when the batch used the last staging slot", async () => {
    native.stagingUsage.mockResolvedValueOnce({ bytes: 0, files: 199 });
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({
      staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }],
      failed: [],
    });
    api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.listUploadedUnpaired).not.toHaveBeenCalled();
  });

  it("does not re-probe a still whose paired row already exists", async () => {
    ledger.listPlannable.mockResolvedValueOnce([]);
    ledger.listUploadedUnpaired.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "done", filename: "done.heic", created_at: 30, status: "uploaded", attempts: 0 },
    ]);
    ledger.getAssetsBulk.mockResolvedValueOnce(new Map([["done#video", { local_id: "done#video" }]]));

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(native.stage).not.toHaveBeenCalled();
  });

  it("skips the backfill when staging has already halted for space", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [], failed: [{ localId: "a", kind: "original", reason: "budget" }] });
    ledger.listUploadedUnpaired.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "done", filename: "done.heic", created_at: 30, status: "uploaded", attempts: 0 },
    ]);

    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    expect(ledger.listUploadedUnpaired).not.toHaveBeenCalled();
    expect(native.stage).toHaveBeenCalledTimes(1);
  });

  /**
   * A full device (or staging folder) used to set the persisted upload block,
   * which nothing cleared when settles freed the room again. It is a timed
   * hold now: an hour, or until the staging folder is seen to have shrunk.
   */
  it("holds planning for an hour on nospace without blocking uploads or charging the asset, then plans again", async () => {
    const clock = fakeClock();
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [], failed: [{ localId: "a", kind: "original", reason: "nospace" }] });
      const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(out.unreadable).toBe(0);
      expect(ledger.setStatus).not.toHaveBeenCalled();
      expect(ledger.bumpAttempts).not.toHaveBeenCalled();
      expect(useUploadBlock.getState().reason).toBeNull();
      // The second (paired-video) call is never made once staging has halted.
      expect(native.stage).toHaveBeenCalledTimes(1);

      ledger.listPlannable.mockClear();
      clock.advance(30 * 60 * 1000);
      expect(await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY })).toMatchObject({ exhausted: true });
      expect(ledger.listPlannable).not.toHaveBeenCalled();

      clock.advance(31 * 60 * 1000);
      ledger.listPlannable.mockResolvedValueOnce([]);
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(ledger.listPlannable).toHaveBeenCalledTimes(1);
    } finally {
      clock.restore();
    }
  });

  it("lifts the nospace hold early once settles have shrunk the staging folder", async () => {
    native.stagingUsage.mockResolvedValueOnce({ bytes: 400 * 1024 * 1024, files: 50 });
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [], failed: [{ localId: "a", kind: "original", reason: "nospace" }] });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });

    ledger.listPlannable.mockClear();
    native.stagingUsage.mockResolvedValueOnce({ bytes: 400 * 1024 * 1024, files: 50 });
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).not.toHaveBeenCalled();

    native.stagingUsage.mockResolvedValueOnce({ bytes: 100 * 1024 * 1024, files: 10 });
    ledger.listPlannable.mockResolvedValueOnce([]);
    await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(ledger.listPlannable).toHaveBeenCalledTimes(1);
  });
});

describe("queueNextBatch inside a bounded window", () => {
  it("asks for as many rows as the time left can stage, not as many as the room allows", async () => {
    const clock = fakeClock();
    try {
      // 20 s to the staging deadline, 5 s set aside for the init-batch round
      // trip, 800 ms per photo by default: 18 rows, not 100.
      await queueNextBatch("w1", bounded(clock.now()));
      expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", 18, 5, { excludeVideos: false, excludeNeedsDownload: true });
      // Outside a window the room is the only bound.
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", 100, 5, { excludeVideos: false });
    } finally {
      clock.restore();
    }
  });

  it("learns the per-file staging time from what the native side reports and sizes the next window with it", async () => {
    const clock = fakeClock();
    native.relaunchWindowOpenedAt = jest.fn(async () => clock.now());
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1), row("b", "b.mov", 2)]);
      native.stage.mockResolvedValueOnce({
        staged: [
          { localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg", elapsedMs: 2_000 },
          { localId: "b", kind: "original", path: "/s/b", size: 10, filename: "b.mov", mime: "video/quicktime", elapsedMs: 10_000 },
        ], failed: [],
      });
      api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });
      await queueNextBatch("w1", bounded(clock.now()));

      // New = old * 0.7 + sample * 0.3.
      expect(stageTimingMs()).toEqual({ photoMs: Math.round(800 * 0.7 + 2_000 * 0.3), videoMs: Math.round(6_000 * 0.7 + 10_000 * 0.3) });
      await queueNextBatch("w1", bounded(clock.now()));
      expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", Math.floor(15_000 / 1_160), 5, expect.anything());
    } finally {
      delete (native as Record<string, unknown>).relaunchWindowOpenedAt;
      clock.restore();
    }
  });

  it("learns nothing from a run that may download, and caps what one local export can teach", async () => {
    const clock = fakeClock();
    native.relaunchWindowOpenedAt = jest.fn(async () => clock.now());
    const one = (elapsedMs: number) => {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg", elapsedMs }], failed: [] });
      api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });
    };
    try {
      // A minute for an iCloud original with the app open.
      one(60_000);
      const open = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(open.stagingMs).toBe(60_000);
      expect(stageTimingMs().photoMs).toBe(800);

      // An export suspended half-way reports the hours it slept.
      for (let i = 0; i < 30; i += 1) { one(3_600_000); await queueNextBatch("w1", bounded(clock.now())); }
      expect(stageTimingMs().photoMs).toBeLessThanOrEqual(3_000);
      // The next window still asks for files, and still stages.
      one(500);
      const out = await queueNextBatch("w1", bounded(clock.now(), 4_000));
      expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", 1, 5, expect.anything());
      expect(native.stage).toHaveBeenCalledWith([{ localId: "a", kind: "original" }], { deadlineMs: clock.now() + 4_000, allowNetwork: false });
      expect(out.planned).toBe(1);
    } finally {
      delete (native as Record<string, unknown>).relaunchWindowOpenedAt;
      clock.restore();
    }
  });

  it("queues the copies an earlier window exported when this one has no staging time left", async () => {
    const clock = fakeClock();
    try {
      ledger.listPendingStagedPaths.mockResolvedValue(["/s/a", "/s/b"]);
      // The third row has no copy: exporting it now would overrun.
      ledger.listPlannable.mockResolvedValueOnce([{ ...row("a", "a.jpg", 1), staged_path: "/s/a" }, { ...row("b", "b.jpg", 2), staged_path: "/s/b" }, row("c", "c.jpg", 3)]);
      native.stage.mockResolvedValueOnce({
        staged: ["a", "b"].map((id) => ({ localId: id, kind: "original", path: `/s/${id}`, size: 10, filename: `${id}.jpg`, mime: "image/jpeg", elapsedMs: 0 })), failed: [],
      });
      api.initBatch.mockResolvedValueOnce({ uploads: ["a", "b"].map((id) => ({ client_ref: id, session_id: `u${id}`, url: `https://r2/${id}`, headers: {}, expires_at: 1 })), refused: [] });

      const out = await queueNextBatch("w1", { deadlineMs: clock.now() - 1, hardEndMs: clock.now() + 8_000 });

      expect(native.stage).toHaveBeenCalledWith([{ localId: "a", kind: "original" }, { localId: "b", kind: "original" }]);
      expect(out.queued).toBe(2);
      // Rows without a copy are still owed.
      expect(out.exhausted).toBe(false);

      // With no time for the server call either, nothing is asked.
      ledger.listPlannable.mockClear();
      await queueNextBatch("w1", { deadlineMs: clock.now() - 1, hardEndMs: clock.now() + 3_000 });
      expect(ledger.listPlannable).not.toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  it("queues carried copies even when they are what fills the staging folder", async () => {
    native.stagingUsage.mockResolvedValue({ bytes: 500 * 1024 * 1024, files: 10 });
    ledger.listPendingStagedPaths.mockResolvedValue(["/s/a"]);
    ledger.listPlannable.mockResolvedValueOnce([{ ...row("a", "a.jpg", 1), staged_path: "/s/a" }, row("b", "b.jpg", 2)]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
    api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "a", session_id: "ua", url: "https://r2/a", headers: {}, expires_at: 1 }], refused: [] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(native.stage.mock.calls[0][0]).toEqual([{ localId: "a", kind: "original" }]);
    expect(out.queued).toBe(1);
  });

  it("cuts the list where the expected exports overrun the time left, pricing videos at their own figure", async () => {
    const clock = fakeClock();
    try {
      // 15 s of staging: two videos at 6 s fit, the third would not.
      ledger.listPlannable.mockResolvedValueOnce([row("v1", "v1.mov", 1), row("v2", "v2.mov", 2), row("v3", "v3.mov", 3), row("v4", "v4.mov", 4)]);
      native.stage.mockResolvedValueOnce({ staged: [], failed: [] });
      const out = await queueNextBatch("w1", bounded(clock.now()));
      expect(native.stage).toHaveBeenCalledWith([{ localId: "v1", kind: "original" }, { localId: "v2", kind: "original" }]);
      // The rows left out were never attempted, so the batch is not spent.
      expect(out.exhausted).toBe(false);
    } finally {
      clock.restore();
    }
  });

  it("stages with the window's deadline and without network on a binary that takes options, and with neither outside a window", async () => {
    const clock = fakeClock();
    native.relaunchWindowOpenedAt = jest.fn(async () => clock.now());
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [], failed: [] });
      await queueNextBatch("w1", bounded(clock.now()));
      expect(native.stage).toHaveBeenLastCalledWith([{ localId: "a", kind: "original" }], { deadlineMs: clock.now() + 20_000, allowNetwork: false });

      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [], failed: [] });
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(native.stage).toHaveBeenLastCalledWith([{ localId: "a", kind: "original" }]);
    } finally {
      delete (native as Record<string, unknown>).relaunchWindowOpenedAt;
      clock.restore();
    }
  });

  it("flags an original that needs a download and leaves such rows out of bounded windows, uncharged", async () => {
    const clock = fakeClock();
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("cloud", "cloud.heic", 1), row("here", "here.jpg", 2)]);
      native.stage.mockResolvedValueOnce({
        staged: [{ localId: "here", kind: "original", path: "/s/here", size: 10, filename: "here.jpg", mime: "image/jpeg" }],
        failed: [{ localId: "cloud", kind: "original", reason: "network_required" }, { localId: "here", kind: "pairedVideo", reason: "deadline" }],
      });
      api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "here", session_id: "u1", url: "https://r2/h", headers: {}, expires_at: 1 }], refused: [] });

      const out = await queueNextBatch("w1", bounded(clock.now()));

      expect(ledger.setNeedsDownload).toHaveBeenCalledWith("w1", ["cloud"], true);
      expect(ledger.bumpAttempts).not.toHaveBeenCalled();
      expect(out.unreadable).toBe(0);
      expect(out.queued).toBe(1);
      expect(ledger.listPlannable).toHaveBeenCalledWith("w1", expect.any(Number), 5, expect.objectContaining({ excludeNeedsDownload: true }));

      // An unbounded run that stages it takes the flag off.
      ledger.listPlannable.mockResolvedValueOnce([{ ...row("cloud", "cloud.heic", 1), needs_download: 1 }]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "cloud", kind: "original", path: "/s/cloud", size: 10, filename: "cloud.heic", mime: "image/heic" }], failed: [] });
      api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", expect.any(Number), 5, { excludeVideos: false });
      expect(ledger.setNeedsDownload).toHaveBeenLastCalledWith("w1", ["cloud"], false);
    } finally {
      clock.restore();
    }
  });

  it("hands the init-batch call the window's abort signal, and none outside a window", async () => {
    const clock = fakeClock();
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });
      await queueNextBatch("w1", bounded(clock.now()));
      expect(api.initBatch).toHaveBeenLastCalledWith("w1", expect.any(Array), { signal: expect.any(AbortSignal) });

      ledger.listPlannable.mockResolvedValueOnce([row("b", "b.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "b", kind: "original", path: "/s/b", size: 10, filename: "b.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockResolvedValueOnce({ uploads: [], refused: [] });
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
      expect(api.initBatch.mock.calls[1]).toHaveLength(2);
    } finally {
      clock.restore();
    }
  });

  it("reads the budget's allowNetwork, allowsCellular and maxFiles: a hold plans a few local-only files that wait for Wi-Fi", async () => {
    native.relaunchWindowOpenedAt = jest.fn(async () => 0);
    try {
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1), row("b", "b.jpg", 2)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockResolvedValueOnce({ uploads: [{ client_ref: "a", session_id: "u1", url: "https://r2/a", headers: {}, expires_at: 1 }], refused: [] });
      useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, wifiOnly: false }, hydrated: true });

      // An unbounded run under a hold: no deadline, but no downloads, no
      // cellular and at most five files, whatever the Wi-Fi setting says.
      await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY, allowNetwork: false, allowsCellular: false, maxFiles: 5 });

      expect(ledger.listPlannable).toHaveBeenCalledWith("w1", 5, 5, expect.objectContaining({ excludeNeedsDownload: true }));
      expect(native.stage).toHaveBeenCalledWith(expect.any(Array), { allowNetwork: false });
      expect(native.enqueue).toHaveBeenCalledWith(expect.any(Array), false);

      // A bounded window that may download (a processing slot with minutes):
      // the rows that need one are listed and the native side is told so.
      ledger.listPlannable.mockResolvedValueOnce([]);
      await queueNextBatch("w1", { deadlineMs: Date.now() + 120_000, allowNetwork: true });
      expect(ledger.listPlannable).toHaveBeenLastCalledWith("w1", expect.any(Number), 5, { excludeVideos: false });
    } finally {
      delete (native as Record<string, unknown>).relaunchWindowOpenedAt;
    }
  });

  it("carries at most fifty staged copies to the next window and removes the rest", async () => {
    const clock = fakeClock();
    try {
      const ids = Array.from({ length: 60 }, (_, i) => `p${String(i).padStart(2, "0")}`);
      ledger.listPlannable.mockResolvedValueOnce(ids.map((id) => ({ ...row(id, `${id}.jpg`, 1), staged_path: `/s/${id}` })));
      native.stage.mockImplementation(async (reqs: { localId: string; kind: string }[]) => ({
        staged: reqs.map((r) => ({ localId: r.localId, kind: r.kind, path: `/s/${r.localId}`, size: 10, filename: `${r.localId}.jpg`, mime: "image/jpeg", elapsedMs: 0 })),
        failed: [],
      }));
      (checkFingerprints as jest.Mock).mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));

      await queueNextBatch("w1", bounded(clock.now()));

      expect(ledger.setStagedPath).toHaveBeenCalledTimes(50);
      expect(native.removeStaged).toHaveBeenCalledWith(ids.slice(50).map((id) => `/s/${id}`));
    } finally {
      native.stage.mockReset();
      native.stage.mockResolvedValue({ staged: [], failed: [] });
      clock.restore();
    }
  });
});

describe("settleFinishedJobs", () => {
  it("completes finished jobs, flips the ledger, deletes staged copies, and requeues failures", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "upl_a", ok: true, httpStatus: 200 }, { jobId: "upl_b", ok: false, httpStatus: 403, error: "HTTP 403" }]);
    ledger.getByJobIds.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "a", job_id: "upl_a", session_id: "upl_a", staged_path: "/s/a", fingerprint: "fpa", created_at: 5, status: "queued" },
      { workspace_id: "w1", local_id: "b", job_id: "upl_b", session_id: "upl_b", staged_path: "/s/b", fingerprint: null, created_at: 6, status: "queued" },
    ]);
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "upl_a", file_id: "file_a", version: 1, size_bytes: 1 }], refused: [] });
    const out = await settleFinishedJobs();
    expect(out).toEqual({ uploaded: 1, requeued: 1 });
    expect(api.completeDirect).toHaveBeenCalledWith([{ session_id: "upl_a", fingerprint: "fpa", source_created_at: 5, source_modified_at: 5 }]);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "file_a" });
    expect(queueDeleteAfterBackup).toHaveBeenCalledWith("a");
    // An expired link is the transport's doing: the row waits with the
    // reason and is not charged.
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "HTTP 403", waiting("expired_link"));
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a", "/s/b"]);
  });

  it("reads failures by what the PUT answered: transport failures wait uncharged, with a hold for a storage 5xx", async () => {
    const clock = fakeClock();
    try {
      native.drain.mockResolvedValueOnce([
        { jobId: "j1", ok: false, httpStatus: 0, error: "The request timed out." },
        { jobId: "j2", ok: false, error: "task missing after relaunch" },
        { jobId: "j3", ok: false, httpStatus: 503, error: "HTTP 503" },
        { jobId: "j4", ok: false, error: "invalid job: unusable url" },
      ]);
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a"), queuedRow("b", "j2", "/s/b"), queuedRow("c", "j3", "/s/c"), queuedRow("d", "j4", "/s/d")]);
      await settleFinishedJobs();
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "The request timed out.", waiting("no_answer"));
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "task missing after relaunch", waiting("task_missing"));
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "c", "HTTP 503", waiting("server_error", clock.now() + 15 * 60 * 1000));
      // Nothing in the table: charged, as before.
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "d", "invalid job: unusable url");
    } finally {
      clock.restore();
    }
  });

  it("reads results through drainKeep and acknowledges them only after the ledger has them", async () => {
    native.drainKeep = jest.fn(async () => [{ jobId: "j1", ok: true }, { jobId: "gone", ok: true }]);
    native.ack = jest.fn(async () => {});
    try {
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
      api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "j1", file_id: "f1", version: 1, size_bytes: 1 }], refused: [] });
      await settleFinishedJobs();
      expect(native.drain).not.toHaveBeenCalled();
      // A result nothing could use is acknowledged too, or it comes back on
      // every settle for good.
      expect(native.ack).toHaveBeenCalledWith(["j1", "gone"]);
      expect(ledger.setStatus.mock.invocationCallOrder[0]).toBeLessThan((native.ack as jest.Mock).mock.invocationCallOrder[0]);
    } finally {
      delete (native as Record<string, unknown>).drainKeep;
      delete (native as Record<string, unknown>).ack;
    }
  });

  it("does not acknowledge results when the settle fails part-way, so they are read again", async () => {
    native.drainKeep = jest.fn(async () => [{ jobId: "j1", ok: true }]);
    native.ack = jest.fn(async () => {});
    try {
      ledger.getByJobIds.mockRejectedValueOnce(new Error("database is locked"));
      await expect(settleFinishedJobs()).rejects.toThrow("database is locked");
      expect(native.ack).not.toHaveBeenCalled();
    } finally {
      delete (native as Record<string, unknown>).drainKeep;
      delete (native as Record<string, unknown>).ack;
    }
  });

  it("acknowledges nothing the API has not registered: the result is read again, also by a new process", async () => {
    native.drainKeep = jest.fn(async () => [{ jobId: "j1", ok: true }]);
    native.ack = jest.fn(async () => {});
    try {
      native.pending.mockResolvedValue([{ jobId: "j1", state: "done", bytesSent: 1, bytesTotal: 1 }]);
      expect(await hasUnsettledResults()).toBe(true);
      ledger.getByJobIds.mockResolvedValue([queuedRow("a", "j1", "/s/a")]);
      api.completeDirect.mockRejectedValueOnce(new Error("Network request failed"));
      await settleFinishedJobs();
      expect((native.ack as jest.Mock).mock.calls.flatMap((c) => c[0])).toEqual([]);
      // Asked about already: not a reason for every job event to settle again.
      expect(await hasUnsettledResults()).toBe(false);

      // The process died; the next one has only what the native side kept.
      __resetTransportState();
      api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "j1", file_id: "f1", version: 1, size_bytes: 1 }], refused: [] });
      expect(await settleFinishedJobs()).toEqual({ uploaded: 1, requeued: 0 });
      expect(native.ack).toHaveBeenLastCalledWith(["j1"]);
    } finally {
      delete (native as Record<string, unknown>).drainKeep;
      delete (native as Record<string, unknown>).ack;
    }
  });

  it("respects the server's pause when the unacknowledged result is read again", async () => {
    const clock = fakeClock();
    native.drainKeep = jest.fn(async () => [{ jobId: "j1", ok: true }]);
    native.ack = jest.fn(async () => {});
    try {
      ledger.getByJobIds.mockResolvedValue([queuedRow("a", "j1", "/s/a")]);
      api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "j1", code: "busy", error: "", retry_after_s: 30 }] });
      await settleFinishedJobs();
      clock.advance(10_000);
      await settleFinishedJobs();
      expect(api.completeDirect).toHaveBeenCalledTimes(1);
    } finally {
      delete (native as Record<string, unknown>).drainKeep;
      delete (native as Record<string, unknown>).ack;
      clock.restore();
    }
  });

  it("leaves a not_uploaded refusal queued and requeues any other refusal", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: true }, { jobId: "j2", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([
      { workspace_id: "w1", local_id: "a", job_id: "j1", session_id: "s1", staged_path: "/s/a", fingerprint: null, created_at: 1, status: "queued" },
      { workspace_id: "w1", local_id: "b", job_id: "j2", session_id: "s2", staged_path: "/s/b", fingerprint: null, created_at: 1, status: "queued" },
    ]);
    api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "s1", code: "not_uploaded", error: "" }, { session_id: "s2", code: "size_mismatch", error: "bad" }] });
    await settleFinishedJobs();
    expect(ledger.requeueToPending).toHaveBeenCalledTimes(1);
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "bad");
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/b"]);
  });

  it("re-opens a session the server no longer has without charging the row", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "s1", ok: true }, { jobId: "s2", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a"), queuedRow("b", "s2", "/s/b")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "s1", code: "not_found", error: "gone" }, { session_id: "s2", code: "not_pending", error: "swept" }] });
    await settleFinishedJobs();
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "gone", waiting("reopen"));
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "swept", waiting("reopen"));
  });

  it("waits out a busy answer for the time the server named before asking again", async () => {
    const clock = fakeClock();
    try {
      native.drain.mockResolvedValueOnce([{ jobId: "s1", ok: true }]);
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
      api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "s1", code: "busy", error: "", retry_after_s: 30 }] });
      await settleFinishedJobs();

      // Too soon: not asked.
      native.drain.mockResolvedValueOnce([]);
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
      clock.advance(10_000);
      await settleFinishedJobs();
      expect(api.completeDirect).toHaveBeenCalledTimes(1);

      native.drain.mockResolvedValueOnce([]);
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
      api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "s1", file_id: "f", version: 1, size_bytes: 1 }], refused: [] });
      clock.advance(21_000);
      expect(await settleFinishedJobs()).toEqual({ uploaded: 1, requeued: 0 });
    } finally {
      clock.restore();
    }
  });

  it("asks about a not_uploaded session again on the next settle, though its result was already drained", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "s1", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "s1", code: "not_uploaded", error: "" }] });
    await settleFinishedJobs();
    expect(native.removeStaged).not.toHaveBeenCalled();

    native.drain.mockResolvedValueOnce([]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "s1", file_id: "file_a", version: 1, size_bytes: 1 }], refused: [] });
    const out = await settleFinishedJobs();

    expect(ledger.getByJobIds).toHaveBeenLastCalledWith(["s1"]);
    expect(api.completeDirect).toHaveBeenLastCalledWith([{ session_id: "s1", fingerprint: null, source_created_at: 1, source_modified_at: 1 }]);
    expect(out).toEqual({ uploaded: 1, requeued: 0 });
    expect(native.removeStaged).toHaveBeenLastCalledWith(["/s/a"]);
  });

  it("keeps a session whose complete-direct call threw, rather than losing the drained result", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "s1", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
    api.completeDirect.mockRejectedValueOnce(new Error("Network request failed"));
    const out = await settleFinishedJobs();
    expect(out).toEqual({ uploaded: 0, requeued: 0 });
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(native.removeStaged).not.toHaveBeenCalled();

    native.drain.mockResolvedValueOnce([]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "s1", file_id: "file_a", version: 1, size_bytes: 1 }], refused: [] });
    expect(await settleFinishedJobs()).toEqual({ uploaded: 1, requeued: 0 });
  });

  it("counts only answered asks towards giving up on a session", async () => {
    // Twelve settles whose complete-direct never gets through: not one ask.
    native.drain.mockResolvedValueOnce([{ jobId: "s1", ok: true }]);
    for (let i = 0; i < 12; i += 1) {
      if (i > 0) native.drain.mockResolvedValueOnce([]);
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
      api.completeDirect.mockRejectedValueOnce(new Error("Network request failed"));
      await settleFinishedJobs();
    }
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    // The session is still being asked about.
    native.drain.mockResolvedValueOnce([]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "s1", file_id: "f", version: 1, size_bytes: 1 }], refused: [] });
    expect(await settleFinishedJobs()).toEqual({ uploaded: 1, requeued: 0 });
  });

  it("gives up on a session the API never registers, and re-uploads the asset", async () => {
    for (let ask = 1; ask <= 10; ask += 1) {
      native.drain.mockResolvedValueOnce(ask === 1 ? [{ jobId: "s1", ok: true }] : []);
      ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "s1", "/s/a")]);
      api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "s1", code: "not_uploaded", error: "" }] });
      const out = await settleFinishedJobs();
      expect(out).toEqual(ask < 10 ? { uploaded: 0, requeued: 0 } : { uploaded: 0, requeued: 1 });
    }
    expect(ledger.requeueToPending).toHaveBeenCalledTimes(1);
    // Charged: an object that never registers after a 2xx PUT is a captive
    // portal, a proxy or a bucket mismatch, and without a charge the asset
    // re-uploads its full bytes forever with nothing visible to the user.
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "object never registered");
    expect(native.removeStaged).toHaveBeenCalledTimes(1);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a"]);
  });

  it("ignores a result for a job the ledger no longer has queued", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: true }, { jobId: "j2", ok: false, error: "HTTP 500" }]);
    ledger.getByJobIds.mockResolvedValueOnce([
      queuedRow("a", "j1", "/s/a", { status: "pending" }),
      queuedRow("b", "j2", "/s/b", { status: "uploaded" }),
    ]);
    const out = await settleFinishedJobs();
    expect(out).toEqual({ uploaded: 0, requeued: 0 });
    expect(api.completeDirect).not.toHaveBeenCalled();
    expect(ledger.setStatus).not.toHaveBeenCalled();
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(native.removeStaged).not.toHaveBeenCalled();
  });
});

describe("settleFinishedJobs serialisation", () => {
  it("queues concurrent settles behind one another: two drains, never overlapping", async () => {
    // `runBackup` settles on its own account, outside the wake-up chain, so
    // two settles CAN be asked for at once. A drain hands each result out
    // exactly once - overlapping them would split one batch of results.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let overlapped = false;
    let inDrain = false;
    native.drain.mockImplementationOnce(async () => {
      inDrain = true;
      await gate;
      inDrain = false;
      return [];
    });
    native.drain.mockImplementationOnce(async () => {
      if (inDrain) overlapped = true;
      return [];
    });

    const first = settleFinishedJobs();
    const second = settleFinishedJobs();
    await Promise.resolve();
    expect(native.drain).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([first, second]);
    expect(native.drain).toHaveBeenCalledTimes(2);
    expect(overlapped).toBe(false);
  });

  it("a failing settle does not strand the next one", async () => {
    native.drain.mockRejectedValueOnce(new Error("native gone"));
    await expect(settleFinishedJobs()).rejects.toThrow("native gone");
    native.drain.mockResolvedValueOnce([]);
    expect(await settleFinishedJobs()).toEqual({ uploaded: 0, requeued: 0 });
  });
});

describe("cancelQueuedJobs", () => {
  it("cancels this workspace's live jobs and sweeps the queued rows iOS no longer holds", async () => {
    // `b` has already been drained (or was never enqueued): it is not in
    // pending(), but its row is just as queued as `a`'s.
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a"), queuedRow("b", "j2", "/s/b")]);
    native.pending.mockResolvedValueOnce([{ jobId: "j1", state: "running" }]);

    await cancelQueuedJobs("w1");

    expect(ledger.listByStatus).toHaveBeenCalledWith("w1", ["queued"], expect.any(Number));
    expect(native.cancel).toHaveBeenCalledWith(["j1"]);
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "Stopped", { charge: false });
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "Stopped", { charge: false });
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a", "/s/b"]);
  });

  it("removes the staged copies pending rows were carrying for the next window", async () => {
    ledger.listByStatus.mockResolvedValueOnce([]);
    ledger.listPendingStagedPaths.mockResolvedValueOnce(["/s/carried"]);
    await cancelQueuedJobs("w1");
    expect(ledger.listPendingStagedPaths).toHaveBeenCalledWith("w1");
    expect(native.cancel).not.toHaveBeenCalled();
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/carried"]);
  });

  it("registers what had already ended instead of taking it back, keeping its staged copy until then", async () => {
    // `a` was uploaded a moment before Stop, `b` is still on its way.
    const rows = [queuedRow("a", "j1", "/s/a"), queuedRow("b", "j2", "/s/b")];
    ledger.listByStatus.mockResolvedValueOnce(rows);
    native.pending.mockResolvedValueOnce([{ jobId: "j1", state: "done" }, { jobId: "j2", state: "running" }]);
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([rows[0]]);
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "j1", file_id: "f1", version: 1, size_bytes: 1 }], refused: [] });

    await cancelQueuedJobs("w1");

    expect(native.cancel).toHaveBeenCalledWith(["j2"]);
    expect(ledger.requeueToPending.mock.calls.map((c) => c[1])).toEqual(["b"]);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "f1" });
    expect(native.removeStaged.mock.calls.map((c) => c[0])).toEqual([["/s/b"], ["/s/a"]]);
  });

  it("leaves an upload the server is still registering queued, to be asked about again", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: true }]);
    ledger.getByJobIds.mockResolvedValue([queuedRow("a", "j1", "/s/a")]);
    api.completeDirect.mockResolvedValue({ completed: [], refused: [{ session_id: "j1", code: "busy", error: "" }] });
    await settleFinishedJobs();
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
    await cancelQueuedJobs("w1");
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(native.removeStaged).not.toHaveBeenCalled();
  });
});

describe("an upload whose answer was lost", () => {
  const stored = { completed: [{ session_id: "j1", file_id: "f1", version: 1, size_bytes: 1, already_completed: true }], refused: [] };

  it("a job that is gone ends as uploaded when the server has the file, and is not sent again", async () => {
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { fingerprint: "fpa", created_at: 7 }), queuedRow("b", "j2", "/s/b")]);
    api.completeDirect.mockResolvedValueOnce({ ...stored, refused: [{ session_id: "j2", code: "not_uploaded", error: "" }] });
    expect(await reconcileQueuedRows()).toBe(1);
    expect(api.completeDirect).toHaveBeenCalledTimes(1);
    expect(api.completeDirect.mock.calls[0][0][0]).toEqual({ session_id: "j1", fingerprint: "fpa", source_created_at: 7, source_modified_at: 7 });
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "f1" });
    expect(queueDeleteAfterBackup).toHaveBeenCalledWith("a");
    expect(ledger.requeueToPending.mock.calls.map((c) => c[1])).toEqual(["b"]);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a", "/s/b"]);
  });

  it.each([["is offline", new ApiError("Network", 0)], ["is down", new ApiError("Oops", 503)]])("a job that is gone stays queued while the server %s", async (_n, error) => {
    ledger.listByStatus.mockResolvedValue([queuedRow("a", "j1", "/s/a")]);
    api.completeDirect.mockRejectedValueOnce(error).mockResolvedValueOnce(stored);
    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(native.removeStaged).not.toHaveBeenCalled();
    await reconcileQueuedRows();
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "f1" });
  });

  it("a call the server refuses outright does not keep the row queued for good", async () => {
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
    api.completeDirect.mockRejectedValueOnce(new ApiError("Not found", 404));
    expect(await reconcileQueuedRows()).toBe(1);
  });

  it("a failed job is asked about too, and one the server cannot be asked about is kept and not counted as unread", async () => {
    let held = [{ jobId: "j1", ok: false, error: "The network connection was lost." }];
    native.drainKeep = jest.fn(async () => held);
    native.ack = jest.fn(async (ids: string[]) => { held = held.filter((h) => !ids.includes(h.jobId)); });
    native.pending.mockImplementation(async () => held.map((h) => ({ jobId: h.jobId, state: "failed" })));
    ledger.getByJobIds.mockResolvedValue([queuedRow("a", "j1", "/s/a")]);
    try {
      api.completeDirect.mockRejectedValueOnce(new ApiError("Network", 0)).mockResolvedValueOnce(stored);
      expect(await settleFinishedJobs()).toEqual({ uploaded: 0, requeued: 0 });
      expect(held).toHaveLength(1);
      expect(await hasUnsettledResults()).toBe(false);
      expect(await settleFinishedJobs()).toEqual({ uploaded: 1, requeued: 0 });
      expect(held).toHaveLength(0);
      expect(ledger.requeueToPending).not.toHaveBeenCalled();
      expect(native.removeStaged).toHaveBeenCalledWith(["/s/a"]);
    } finally {
      delete (native as Record<string, unknown>).drainKeep;
      delete (native as Record<string, unknown>).ack;
    }
  });
});

describe("photos the in-process engine is uploading", () => {
  afterEach(() => { __resetBackupCompletion(); useUploadStore.setState({ items: [] } as never); });

  it("are left out of the batch, which lists past them to fill its room", async () => {
    registerBackupUpload("bk_1", "w1", "a");
    registerBackupUpload("bk_2", "w2", "b"); // the same photo, for another workspace
    useUploadStore.setState({ items: [{ id: "bk_1", status: "uploading" }, { id: "bk_2", status: "queued" }] } as never);
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1), row("b", "b.jpg", 2)]);
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY, maxFiles: 5 });
    expect(ledger.listPlannable.mock.calls[0][1]).toBe(6);
    expect(native.stage.mock.calls[0][0]).toEqual([{ localId: "b", kind: "original" }]);
    expect(out.exhausted).toBe(true);
  });
});

describe("reconcileQueuedRows", () => {
  it("returns a row whose job no longer exists natively to pending and drops its staged copy", async () => {
    // `a` is still with iOS. `b` is the force-quit case: its row was marked
    // queued and the process died before (or during) enqueue, so nothing will
    // ever finish it and nothing will ever drain it.
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a"), queuedRow("b", "j2", "/s/b")]);
    native.pending.mockResolvedValueOnce([{ jobId: "j1", state: "queued" }]);

    expect(await reconcileQueuedRows()).toBe(1);

    expect(ledger.listByStatus).toHaveBeenCalledWith("w1", ["queued"], expect.any(Number));
    expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "job missing after relaunch", { charge: false, reason: "job_missing", code: "job_missing" });
    expect(ledger.requeueToPending).toHaveBeenCalledTimes(1);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/b"]);
  });

  /**
   * A job iOS has deferred for days (Low Power Mode, a flat battery) outlives
   * its presigned link, and the PUT then answers 403. The row is read before
   * that happens: a fresh link from the server where there is one, with the
   * stale job cancelled FIRST - the job id is the session id, and a stale
   * task finishing later would be read as the new job's answer.
   */
  it("re-signs a queued job whose link has expired, cancelling the stale job before enqueueing the new link", async () => {
    const clock = fakeClock();
    try {
      const expiredAt = Math.floor(clock.now() / 1000) - 10;
      ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { expires_at: expiredAt, size: 10, fingerprint: "fpa", content_type: "image/jpeg" }), queuedRow("b", "j2", "/s/b", { expires_at: expiredAt + 7 * 24 * 3600 })]);
      native.pending.mockResolvedValue([{ jobId: "j1", state: "queued" }, { jobId: "j2", state: "queued" }]);
      (resignDirect as jest.Mock).mockResolvedValueOnce({ uploads: [{ session_id: "j1", url: "https://r2/a2", headers: {}, expires_at: expiredAt + 7 * 24 * 3600 }], refused: [] });

      expect(await reconcileQueuedRows()).toBe(0);

      expect(resignDirect).toHaveBeenCalledWith(["j1"]);
      expect(native.cancel).toHaveBeenCalledWith(["j1"]);
      expect(ledger.markQueued).toHaveBeenCalledWith("w1", "a", { sessionId: "j1", jobId: "j1", stagedPath: "/s/a", fingerprint: "fpa", size: 10, expiresAt: expiredAt + 7 * 24 * 3600, contentType: "image/jpeg" });
      // The server re-signs without a type; the one the session was opened with goes along.
      expect(native.enqueue).toHaveBeenCalledWith([{ jobId: "j1", path: "/s/a", url: "https://r2/a2", headers: { "Content-Type": "image/jpeg" } }], false);
      expect(native.cancel.mock.invocationCallOrder[0]).toBeLessThan(native.enqueue.mock.invocationCallOrder[0]);
      expect(ledger.requeueToPending).not.toHaveBeenCalled();
      // The job whose link still has a week left is untouched.
      expect(native.cancel).not.toHaveBeenCalledWith(["j2"]);
    } finally {
      clock.restore();
    }
  });

  it("re-opens an expired job uncharged when the server has no re-sign route, and stops asking for a day", async () => {
    const clock = fakeClock();
    try {
      const expiredAt = Math.floor(clock.now() / 1000) - 10;
      ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { expires_at: expiredAt })]);
      native.pending.mockResolvedValue([{ jobId: "j1", state: "queued" }]);
      (resignDirect as jest.Mock).mockRejectedValueOnce(new ApiError("Not found", 404));

      expect(await reconcileQueuedRows()).toBe(1);

      expect(native.cancel).toHaveBeenCalledWith(["j1"]);
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "HTTP 403", waiting("expired_link"));
      expect(native.removeStaged).toHaveBeenCalledWith(["/s/a"]);
      expect(native.enqueue).not.toHaveBeenCalled();

      // Not asked again before tomorrow.
      ledger.listByStatus.mockResolvedValueOnce([queuedRow("c", "j3", "/s/c", { expires_at: expiredAt })]);
      native.pending.mockResolvedValue([{ jobId: "j3", state: "queued" }]);
      clock.advance(60 * 60 * 1000);
      expect(await reconcileQueuedRows()).toBe(1);
      expect(resignDirect).toHaveBeenCalledTimes(1);
    } finally {
      clock.restore();
    }
  });

  it("reads the re-sign refusal: a session that is gone is reopened, one not started yet waits for the server's moment", async () => {
    const clock = fakeClock();
    try {
      const expiredAt = Math.floor(clock.now() / 1000) - 10;
      ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { expires_at: expiredAt }), queuedRow("b", "j2", "/s/b", { expires_at: expiredAt })]);
      native.pending.mockResolvedValue([{ jobId: "j1", state: "queued" }, { jobId: "j2", state: "queued" }]);
      (resignDirect as jest.Mock).mockResolvedValueOnce({
        uploads: [],
        refused: [{ session_id: "j1", code: "expired", error: "Upload link expired" }, { session_id: "j2", code: "not_started", error: "Could not sign the upload" }],
      });

      expect(await reconcileQueuedRows()).toBe(2);

      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "a", "Upload link expired", waiting("reopen"));
      expect(ledger.requeueToPending).toHaveBeenCalledWith("w1", "b", "Could not sign the upload", waiting("busy", clock.now() + 60_000));
      expect(ledger.bumpAttempts).not.toHaveBeenCalled();
      expect(native.removeStaged).toHaveBeenCalledWith(["/s/a", "/s/b"]);
    } finally {
      clock.restore();
    }
  });

  it("leaves an expired job alone when the re-sign call itself could not get through", async () => {
    const clock = fakeClock();
    try {
      const expiredAt = Math.floor(clock.now() / 1000) - 10;
      ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { expires_at: expiredAt })]);
      native.pending.mockResolvedValue([{ jobId: "j1", state: "queued" }]);
      (resignDirect as jest.Mock).mockRejectedValueOnce(new ApiError("Network request failed", 0));
      expect(await reconcileQueuedRows()).toBe(0);
      expect(native.cancel).not.toHaveBeenCalled();
      expect(ledger.requeueToPending).not.toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  it("does not re-sign a job that has already finished", async () => {
    const done = [{ jobId: "j1", state: "done", bytesSent: 1, bytesTotal: 1 }];
    native.pending.mockResolvedValue(done);
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { expires_at: 1 })]);
    expect(await reconcileQueuedRows()).toBe(0);
    expect(resignDirect).not.toHaveBeenCalled();
    expect(native.cancel).not.toHaveBeenCalled();
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
  });

  it("leaves a finished session the API has not registered yet alone", async () => {
    // Drained, uploaded, and answered `not_uploaded`: the job is gone from
    // pending() but the row is one settle away from being completed. Requeuing
    // it here would upload the same asset a second time.
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "j1", code: "not_uploaded", error: "" }] });
    await settleFinishedJobs();

    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
    native.pending.mockResolvedValueOnce([]);

    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
  });

  /**
   * The settings used to be the source of this list, so a workspace the user
   * took OUT of the destinations was never swept again: its rows stayed queued
   * forever and their staged copies held the budget with nothing left that
   * could name them.
   */
  it("sweeps every workspace the LEDGER knows, not the ones the settings name", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, destinationIds: ["wA"] }, hydrated: true });
    ledger.distinctWorkspaceIds.mockResolvedValueOnce(["wOld", "w1"]);

    await reconcileQueuedRows();

    // wOld has rows and no longer appears in the settings; wA is named by the
    // settings but has no rows yet, so there is nothing of its to sweep.
    expect(ledger.listByStatus.mock.calls.map((c) => c[0])).toEqual(["wOld", "w1"]);
  });

  it("leaves a workspace alone while a batch of its own is between markQueued and enqueue", async () => {
    const { reachedEnqueue, release, planning } = batchStuckAtEnqueue();
    await reachedEnqueue; // the row is queued; iOS has not been handed the job

    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.listByStatus).not.toHaveBeenCalled();

    release();
    await planning;
  });

  it("does not requeue a row a batch queued while the listing was out", async () => {
    // The listing is an await: a whole batch can start AND finish inside it,
    // so the pending() snapshot taken before it knows nothing of that job.
    ledger.listByStatus.mockImplementationOnce(async () => {
      const { reachedEnqueue, release, planning } = batchStuckAtEnqueue();
      await reachedEnqueue;
      release();
      await planning;
      return [queuedRow("a", "j9", "/s/a")];
    });
    native.pending
      .mockResolvedValueOnce([])                                 // before the listing: nothing yet
      .mockResolvedValueOnce([{ jobId: "j9", state: "queued" }]); // after it: iOS has the job

    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(native.removeStaged).not.toHaveBeenCalled();
  });

  it("skips the workspace when a batch is still in flight once the listing returns", async () => {
    let started: { release: () => void; planning: Promise<unknown> } | null = null;
    ledger.listByStatus.mockImplementationOnce(async () => {
      const b = batchStuckAtEnqueue();
      await b.reachedEnqueue;
      started = b;
      return [queuedRow("a", "j9", "/s/a")];
    });

    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.requeueToPending).not.toHaveBeenCalled();

    started!.release();
    await started!.planning;
  });

  it("asks nothing when there is no workspace to sweep", async () => {
    useWorkspaceStore.setState({ activeId: null } as never);
    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.listByStatus).not.toHaveBeenCalled();
  });
});

describe("sweepStagedOrphans", () => {
  it("keeps the staged copies of every queued row across the ledger's workspaces, and nothing else", async () => {
    ledger.distinctWorkspaceIds.mockResolvedValueOnce(["wOld", "w1"]);
    ledger.listByStatus
      .mockResolvedValueOnce([queuedRow("old", "j0", "/s/old")])
      .mockResolvedValueOnce([queuedRow("a", "j1", "/s/a"), queuedRow("b", "j2", null)]);

    await sweepStagedOrphans();

    expect(native.sweepStaging).toHaveBeenCalledWith(["/s/old", "/s/a"]);
  });

  it("keeps the staged copies pending rows carry from an earlier window", async () => {
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
    ledger.listPendingStagedPaths.mockResolvedValueOnce(["/s/carried"]);
    await sweepStagedOrphans();
    expect(native.sweepStaging).toHaveBeenCalledWith(["/s/a", "/s/carried"]);
  });

  it("does not sweep while a batch is between staging and markQueued", async () => {
    const { reachedEnqueue, release, planning } = batchStuckAtEnqueue();
    await reachedEnqueue;

    await sweepStagedOrphans();
    // Its staged copies have no queued row yet in the ledger the sweep reads,
    // so a sweep now would delete the files out from under the enqueue.
    expect(native.sweepStaging).not.toHaveBeenCalled();

    release();
    await planning;
  });

  it("keeps a large staged copy the caller still owns, and takes it once released", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("big", "big.mov", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [{ localId: "big", kind: "original", path: "/s/big.mov", size: 5 * 1024 * 1024 * 1024, filename: "big.mov", mime: "video/quicktime" }], failed: [] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(out.large.map((l) => l.path)).toEqual(["/s/big.mov"]);

    // The row stays pending while the caller's multipart upload runs, so only
    // this hold stops the sweep deleting the file mid-upload.
    await sweepStagedOrphans();
    expect(native.sweepStaging).toHaveBeenLastCalledWith(["/s/big.mov"]);

    releaseStagedLarge(["/s/big.mov"]);
    await sweepStagedOrphans();
    expect(native.sweepStaging).toHaveBeenLastCalledWith([]);
  });

  it("does nothing when the installed native build has no sweepStaging", async () => {
    const saved = native.sweepStaging;
    delete (native as Record<string, unknown>).sweepStaging;
    await expect(sweepStagedOrphans()).resolves.toBeUndefined();
    expect(ledger.listByStatus).not.toHaveBeenCalled();
    (native as Record<string, unknown>).sweepStaging = saved;
  });
});

describe("clearBackgroundUploads", () => {
  it("cancels every pending job and removes the staged copies behind them", async () => {
    native.pending.mockResolvedValueOnce([{ jobId: "j1", state: "running" }, { jobId: "j2", state: "queued" }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a"), queuedRow("b", "j2", "/s/b")]);

    await clearBackgroundUploads();

    expect(native.cancel).toHaveBeenCalledWith(["j1", "j2"]);
    expect(ledger.getByJobIds).toHaveBeenCalledWith(["j1", "j2"]);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a", "/s/b"]);
  });

  it("forgets sessions still awaiting their object, so the next account never sees them", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: true }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a")]);
    api.completeDirect.mockResolvedValueOnce({ completed: [], refused: [{ session_id: "j1", code: "not_uploaded", error: "" }] });
    await settleFinishedJobs();

    native.pending.mockResolvedValueOnce([]);
    await clearBackgroundUploads();

    native.drain.mockResolvedValueOnce([]);
    ledger.getByJobIds.mockClear();
    expect(await settleFinishedJobs()).toEqual({ uploaded: 0, requeued: 0 });
    expect(ledger.getByJobIds).not.toHaveBeenCalled();
  });

  it("also drops the staged copy of a row whose job iOS has already reported", async () => {
    // Drained but never completed (the API never registered the object): iOS
    // knows nothing about it any more, so pending() cannot name its copy.
    native.pending.mockResolvedValueOnce([]);
    ledger.listByStatus.mockResolvedValueOnce([queuedRow("c", "j3", "/s/c")]);

    await clearBackgroundUploads();

    expect(native.cancel).not.toHaveBeenCalled();
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/c"]);
  });

  it("also drops the staged copies pending rows were carrying", async () => {
    native.pending.mockResolvedValueOnce([]);
    ledger.listPendingStagedPaths.mockResolvedValueOnce(["/s/carried"]);
    await clearBackgroundUploads();
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/carried"]);
  });

  it("cancels nothing and removes nothing when there is nothing left", async () => {
    native.pending.mockResolvedValueOnce([]);
    await clearBackgroundUploads();
    expect(native.cancel).not.toHaveBeenCalled();
    expect(ledger.getByJobIds).not.toHaveBeenCalled();
    expect(native.removeStaged).not.toHaveBeenCalled();
  });
});

describe("a session the server finished by itself", () => {
  const expired = () => queuedRow("a", "j1", "/s/a", { expires_at: Math.floor(Date.now() / 1000) - 10 });
  beforeEach(() => {
    ledger.listByStatus.mockResolvedValueOnce([expired()]);
    native.pending.mockResolvedValue([{ jobId: "j1", state: "queued" }]);
  });
  afterEach(() => { native.pending.mockResolvedValue([]); });

  it("is confirmed with what only the phone knows, before the row is uploaded", async () => {
    (resignDirect as jest.Mock).mockResolvedValueOnce({ uploads: [], refused: [{ session_id: "j1", code: "completed", file_id: "file_1" }] });
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "j1", file_id: "file_1", version: 1, size_bytes: 1, already_completed: true }], refused: [] });
    api.completeDirect.mockClear();
    expect(await reconcileQueuedRows()).toBe(0);
    const row = expired();
    expect(api.completeDirect).toHaveBeenCalledTimes(1);
    expect(api.completeDirect).toHaveBeenCalledWith([{ session_id: "j1", fingerprint: row.fingerprint ?? null, source_created_at: row.created_at, source_modified_at: row.created_at }]);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "file_1" });
  });

  it("is uploaded all the same when the confirmation gets no answer", async () => {
    (resignDirect as jest.Mock).mockResolvedValueOnce({ uploads: [], refused: [{ session_id: "j1", code: "completed", file_id: "file_1" }] });
    api.completeDirect.mockRejectedValueOnce(new Error("Network request failed"));
    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "file_1" });
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
  });

  it("is uploaded, with its file, and nothing is sent again", async () => {
    (resignDirect as jest.Mock).mockResolvedValueOnce({ uploads: [], refused: [{ session_id: "j1", code: "completed", error: "Upload session is already completed", file_id: "file_1" }] });
    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "file_1" });
    expect(queueDeleteAfterBackup).toHaveBeenCalledWith("a");
    expect(native.cancel).toHaveBeenCalledWith(["j1"]);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a"]);
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(native.enqueue).not.toHaveBeenCalled();
  });

  it("without the file's id, the next settle asks for it", async () => {
    (resignDirect as jest.Mock).mockResolvedValueOnce({ uploads: [], refused: [{ session_id: "j1", code: "completed" }] });
    expect(await reconcileQueuedRows()).toBe(0);
    expect(ledger.setStatus).not.toHaveBeenCalled();
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    native.pending.mockResolvedValue([]);
    ledger.getByJobIds.mockResolvedValueOnce([expired()]);
    api.completeDirect.mockResolvedValueOnce({ completed: [{ session_id: "j1", file_id: "file_1", version: 1, size_bytes: 1, already_completed: true }], refused: [] });
    expect(await settleFinishedJobs()).toEqual({ uploaded: 1, requeued: 0 });
    expect(ledger.setStatus).toHaveBeenCalledWith("w1", "a", "uploaded", { remoteFileId: "file_1" });
  });
});

describe("a window taken back in the middle of a batch", () => {
  it.each([["a bounded window", () => Date.now() + 60_000], ["a session without a deadline", () => Number.POSITIVE_INFINITY]] as const)(
    "%s: the call in flight is dropped and the exports stay on their rows", async (_n, deadline) => {
      const abort = new AbortController();
      ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
      native.stage.mockResolvedValueOnce({ staged: [{ localId: "a", kind: "original", path: "/s/a", size: 10, filename: "a.jpg", mime: "image/jpeg" }], failed: [] });
      api.initBatch.mockImplementationOnce(() => { abort.abort(); return new Promise(() => {}); });
      const out = await queueNextBatch("w1", { deadlineMs: deadline(), signal: abort.signal });
      expect(out.queued).toBe(0);
      expect(ledger.setStagedPath).toHaveBeenCalledWith("w1", "a", "/s/a");
      expect(native.enqueue).not.toHaveBeenCalled();
      expect(native.removeStaged).not.toHaveBeenCalled();
      expect(ledger.bumpAttempts).not.toHaveBeenCalled();
    });

  it("stages no further files once it is gone", async () => {
    const abort = new AbortController();
    ledger.listPlannable.mockResolvedValueOnce(Array.from({ length: 30 }, (_, i) => row(`p${i}`, `p${i}.jpg`, i)));
    native.stage.mockImplementationOnce(async () => { abort.abort(); return { staged: [], failed: [] }; });
    await queueNextBatch("w1", { deadlineMs: Date.now() + 600_000, signal: abort.signal });
    expect(native.stage).toHaveBeenCalledTimes(1);
  });
});

describe("a ledger shared with the photo library's extension", () => {
  const photo = (id: string, size = 10) => ({ localId: id, kind: "original", path: `/s/${id}`, size, filename: `${id}.jpg`, mime: "image/jpeg" });
  const session = (id: string) => ({ client_ref: id, session_id: `j_${id}`, url: `https://r2/${id}`, headers: {}, expires_at: 1 });
  beforeEach(() => { ledger.isLedgerShared.mockResolvedValue(true); ledger.leaseRows.mockReset().mockImplementation(async (_ws: string, ids: string[]) => ids); });
  afterEach(() => { ledger.isLedgerShared.mockResolvedValue(false); });

  it("exports only the rows it got, for the window and ten minutes, and lets go of them after", async () => {
    const now = Date.now();
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1), row("ext", "ext.jpg", 2)]);
    ledger.leaseRows.mockResolvedValueOnce(["a"]);
    ledger.getAssetsBulk.mockResolvedValueOnce(new Map([["ext", { ...row("ext", "ext.jpg", 2), status: "pending", lease_owner: "ext", lease_until: now + 60_000 }]]));
    native.stage.mockResolvedValueOnce({ staged: [photo("a")], failed: [] });
    api.initBatch.mockResolvedValueOnce({ uploads: [session("a")], refused: [] });
    const budget = bounded(now);
    expect(await queueNextBatch("w1", budget)).toMatchObject({ queued: 1, planned: 1, exhausted: false });
    expect(ledger.leaseRows).toHaveBeenCalledWith("w1", ["a", "ext"], "app", budget.hardEndMs + 10 * 60_000);
    expect(native.stage.mock.calls[0][0]).toEqual([{ localId: "a", kind: "original" }]);
    expect(ledger.releaseLeases).toHaveBeenLastCalledWith("app", { workspaceId: "w1", localIds: ["a"] });
  });

  it("lets go when the batch throws, and keeps a large file it handed to the caller", async () => {
    await batchWithFailingInit(new Error("down"));
    expect(ledger.releaseLeases).toHaveBeenLastCalledWith("app", { workspaceId: "w1", localIds: ["a"] });
    ledger.releaseLeases.mockClear();
    ledger.listPlannable.mockResolvedValueOnce([row("big", "big.jpg", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [photo("big", 5 * 1024 ** 3)], failed: [] });
    const out = await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY });
    expect(out.large).toHaveLength(1);
    expect(ledger.releaseLeases).not.toHaveBeenCalledWith("app", expect.objectContaining({ localIds: expect.arrayContaining(["big"]) }));
    releaseStagedLarge(["/s/big"]);
  });

  it("drops the motion half the extension took while it was being exported", async () => {
    ledger.listPlannable.mockResolvedValueOnce([row("a", "a.jpg", 1)]);
    native.stage.mockResolvedValueOnce({ staged: [photo("a")], failed: [] })
      .mockResolvedValueOnce({ staged: [{ ...photo("a"), kind: "pairedVideo", path: "/s/a.MOV", filename: "a.MOV", mime: "video/quicktime" }], failed: [] });
    ledger.leaseRows.mockImplementation(async (_ws: string, ids: string[]) => ids.filter((id) => id !== "a#video"));
    ledger.getAssetsBulk.mockResolvedValueOnce(new Map()).mockResolvedValueOnce(new Map([["a#video", { status: "uploaded" }]]));
    api.initBatch.mockResolvedValueOnce({ uploads: [session("a")], refused: [] });
    expect((await queueNextBatch("w1", { deadlineMs: Number.POSITIVE_INFINITY })).queued).toBe(1);
    expect(api.initBatch).toHaveBeenCalledTimes(1);
    expect(native.removeStaged).toHaveBeenCalledWith(["/s/a.MOV"]);
  });

  it("a late result for a row the extension has finished changes nothing", async () => {
    native.drain.mockResolvedValueOnce([{ jobId: "j1", ok: false, httpStatus: 403 }]);
    ledger.getByJobIds.mockResolvedValueOnce([queuedRow("a", "j1", "/s/a", { status: "uploaded", ext_job_id: "J" })]);
    expect(await settleFinishedJobs()).toEqual({ uploaded: 0, requeued: 0 });
    expect(ledger.requeueToPending).not.toHaveBeenCalled();
    expect(ledger.setStatus).not.toHaveBeenCalled();
  });
});
