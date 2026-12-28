import { useUploadStore } from "./store";
import {
  startUploads, retryItem, classifyUploadError, classifyBackupUploadError, drainPump, setBackupPumpDeadline, isBackupPumpPastDeadline,
  closeBackupPumpWindow, setBackupForegroundSession, __setUploadRetryDelay, capBackoffMs,
} from "./controller";
import { ApiError } from "@/api/errors";
import { NoAnswerError, UploadHttpError } from "./uploadError";
import { setBackupUploadStart } from "./backupStart";
import type { UploadItem } from "./types";
import type { UploadKey } from "./uploadKey";

// Named with a `mock` prefix: babel-plugin-jest-hoist only allows a
// jest.mock() factory to reference out-of-scope variables that are either
// "pure" (e.g. object/array literals) or explicitly escape-hatched via a
// `mock`-prefixed name - `jest.fn()` is a call expression, so it isn't
// considered pure and needs the naming convention (see runner.test.ts for
// the same mechanism applied to a different case).
const mockUploadOne = jest.fn();
jest.mock("./runner", () => ({ uploadOne: (...a: any[]) => mockUploadOne(...a) }));
jest.mock("@/lib/queryClient", () => ({ queryClient: { invalidateQueries: jest.fn() } }));
const mockDeleteAsync = jest.fn(async (..._a: any[]) => {});
jest.mock("expo-file-system/legacy", () => ({ deleteAsync: (...a: any[]) => mockDeleteAsync(...a), FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 } }));
import { queryClient } from "@/lib/queryClient";
import { useUploadBlock } from "./uploadBlock";
import { usePacing } from "./pacing";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "@/backup/settings";

const mk = (id: string, workspaceId = "w1"): UploadItem => ({ id, name: id, uri: "file://" + id, size: 1, mime: "image/jpeg", folderId: null, workspaceId, status: "queued", progress: 0 });

beforeEach(() => {
  useUploadStore.setState({ items: [] });
  useUploadBlock.setState({ reason: null });
  usePacing.setState({ thermal: "nominal", charging: true, connected: true, onWifi: true, policyOverride: { wifi: false, charging: false } });
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
  jest.clearAllMocks();
});

describe("controller", () => {
  it("uploads all queued items and marks them done + invalidates files", async () => {
    mockUploadOne.mockImplementation(async (_item, _ws, onP) => { onP(1); return { fileId: "file_x", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a"), mk("b")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    const items = useUploadStore.getState().items;
    expect(items.every((i) => i.status === "done")).toBe(true);
    expect(items.every((i) => i.fileId === "file_x")).toBe(true);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["files"] });
    // The Library tab is its own query root, so a photo that just uploaded is
    // only visible there if this fires too.
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["library"] });
  });

  it("marks a failing item as error with the message", async () => {
    mockUploadOne.mockRejectedValue(new Error("nope"));
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    const item = useUploadStore.getState().items[0];
    expect(item.status).toBe("error");
    expect(item.error).toBe("nope");
  });

  it("uploads each item against its own stamped workspace, even when they differ", async () => {
    mockUploadOne.mockImplementation(async (_item, _ws, onP) => { onP(1); return { fileId: "file_x", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a", "w1"), mk("b", "w2")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    const calledWorkspaces = mockUploadOne.mock.calls.map((c) => c[1]).sort();
    expect(calledWorkspaces).toEqual(["w1", "w2"]);
  });

  it("retryItem requeues an errored item and drains it without a workspace argument", async () => {
    mockUploadOne.mockRejectedValueOnce(new Error("nope")).mockImplementation(async (_item, _ws, onP) => { onP(1); return { fileId: "file_y", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items[0].status).toBe("error");
    retryItem("a");
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items[0].status).toBe("done");
    expect(useUploadStore.getState().items[0].fileId).toBe("file_y");
  });

  it("backs off and requeues (not errors) on the concurrency cap, then retries to done", async () => {
    __setUploadRetryDelay(5);
    mockUploadOne
      .mockRejectedValueOnce(new Error("You have 5 uploads in progress. Wait for them to finish before starting more."))
      .mockImplementation(async (_i: any, _w: any, onP: any) => { onP(1); return { fileId: "file_z", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 60));
    // Requeued + retried rather than hard-failing -> ends "done", not "error".
    expect(useUploadStore.getState().items[0].status).toBe("done");
    expect(useUploadStore.getState().items[0].fileId).toBe("file_z");
    __setUploadRetryDelay(5000);
  });

  /**
   * The cap used to be retried forever at a flat delay. A slot that never
   * frees kept the phone re-asking every 5s for the rest of the session.
   */
  it("backs off exponentially on repeated cap answers and gives up as a retryable error", async () => {
    __setUploadRetryDelay(1);
    mockUploadOne.mockRejectedValue(new Error("You have 5 uploads in progress. Wait for them to finish before starting more."));
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    // 40 attempts: 1+2+4+8 then 12ms x 36 = ~450ms of backoff in total.
    await new Promise((r) => setTimeout(r, 1500));
    expect(mockUploadOne).toHaveBeenCalledTimes(41);
    expect(useUploadStore.getState().items[0].status).toBe("error");
    expect(useUploadStore.getState().items[0].error).toMatch(/uploads in progress/);
    // A manual retry starts the count over rather than failing on the spot.
    mockUploadOne.mockClear();
    mockUploadOne
      .mockRejectedValueOnce(new Error("You have 5 uploads in progress."))
      .mockImplementation(async (_i: any, _w: any, onP: any) => { onP(1); return { fileId: "file_c", sizeBytes: null }; });
    retryItem("a");
    await new Promise((r) => setTimeout(r, 60));
    expect(useUploadStore.getState().items[0].status).toBe("done");
    __setUploadRetryDelay(5000);
  });

  it("doubles the cap backoff from the base delay and caps it at 12x", () => {
    expect(capBackoffMs(1, 5000)).toBe(5000);
    expect(capBackoffMs(2, 5000)).toBe(10000);
    expect(capBackoffMs(4, 5000)).toBe(40000);
    expect(capBackoffMs(5, 5000)).toBe(60000);
    expect(capBackoffMs(40, 5000)).toBe(60000);
  });

  it("retries a transient network error (bounded), then succeeds", async () => {
    __setUploadRetryDelay(5);
    mockUploadOne
      .mockRejectedValueOnce(new Error("Error Domain=NSURLErrorDomain Code=-1009 offline"))
      .mockImplementation(async (_i: any, _w: any, onP: any) => { onP(1); return { fileId: "file_n", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 60));
    expect(useUploadStore.getState().items[0].status).toBe("done");
    __setUploadRetryDelay(5000);
  });

  it("aborts the whole batch on a fatal (quota) error - queued files are never attempted", async () => {
    mockUploadOne.mockRejectedValue(new Error("Storage limit reached (5 GB of 5 GB used). Upgrade to get more space."));
    useUploadStore.getState().enqueue([mk("a"), mk("b"), mk("c"), mk("d")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 40));
    const items = useUploadStore.getState().items;
    expect(items.every((i) => i.status === "error")).toBe(true);
    expect(items.every((i) => /Storage limit/.test(i.error ?? ""))).toBe(true);
    // "d" was queued when the first fatal hit -> aborted, never uploaded (concurrency 3).
    expect(mockUploadOne.mock.calls.length).toBeLessThanOrEqual(3);
    // The fatal error also pauses auto-backups until a manual retry.
    expect(useUploadBlock.getState().reason).toMatch(/Storage limit/);
  });

  it("keeps draining the queue even if an item vanishes from the store mid-flight", async () => {
    mockUploadOne.mockImplementation(async (_item, _ws, onP) => { onP(1); return { fileId: "file_x", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a"), mk("b"), mk("c")]);
    // Remove "b" the instant it's picked up (still "uploading"), simulating the
    // near-unreachable not-found branch in runItem - the pump must not stall.
    const unsub = useUploadStore.subscribe((s) => {
      const b = s.items.find((i) => i.id === "b");
      if (b && b.status === "uploading") useUploadStore.getState().remove("b");
    });
    startUploads();
    await new Promise((r) => setTimeout(r, 30));
    unsub();
    const remaining = useUploadStore.getState().items;
    expect(remaining.map((i) => i.id).sort()).toEqual(["a", "c"]);
    expect(remaining.every((i) => i.status === "done")).toBe(true);
  });
});

/** Wait for what the queue does in its own time, which can take a while on a busy machine. */
const until = async (done: () => boolean) => {
  for (const end = Date.now() + 4000; !done() && Date.now() < end;) await new Promise((r) => setTimeout(r, 2));
};
const statusOf = (id: string) => useUploadStore.getState().items.find((i) => i.id === id)?.status;

describe("the progress of an upload that sends its bytes again", () => {
  // It does so after a renewed sign-in, and when it changes from one request to
  // init and a PUT: all within one try.
  it("does not go back on the row", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => {
      for (const p of [0.3, 0.8, 0.1, 0.5, 0.9, 1]) onP(p);
      return { fileId: "file_p", sizeBytes: null };
    });
    useUploadStore.getState().enqueue([mk("a")]);
    const seen: number[] = [];
    const stop = useUploadStore.subscribe((s) => { if (s.items[0].progress !== seen[seen.length - 1]) seen.push(s.items[0].progress); });
    startUploads();
    await until(() => statusOf("a") === "done");
    stop();
    expect(seen).toEqual([0, 0.3, 0.8, 0.9, 1]);
  });
});

describe("the key of a small file", () => {
  const SLOTS_FULL = "You have 5 uploads in progress. Wait for them to finish before starting more.";
  beforeEach(() => __setUploadRetryDelay(1));
  afterEach(() => __setUploadRetryDelay(5000));

  it("goes out again with every retry of a lost answer, and with a tap on Retry", async () => {
    const seen: UploadKey[] = [];
    mockUploadOne.mockImplementation(async (item: UploadItem, _w, _p, opts) => {
      seen.push(item.uploadKey!);
      opts.onKey({ key: item.uploadKey!.key, sentFor: "these bytes" });
      throw new NoAnswerError("Ağ isteği başarısız oldu", false);
    });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await until(() => statusOf("a") === "error");
    expect(seen).toHaveLength(4);
    retryItem("a");
    await until(() => statusOf("a") === "error");

    expect(seen).toHaveLength(8);
    expect(new Set(seen.map((k) => k.key)).size).toBe(1);
    // What it was sent for is on the row from the first try on.
    expect(seen.map((k) => k.sentFor)).toEqual([undefined, ...Array(7).fill("these bytes")]);
  });

  it("is the new one after a refusal", async () => {
    mockUploadOne.mockImplementationOnce(async (_i, _w, _p, opts) => {
      opts.onKey({ key: "the next one" });
      throw new ApiError("Destination folder not found", 404);
    }).mockResolvedValue({ fileId: "file_k", sizeBytes: null });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await until(() => statusOf("a") === "error");
    expect(useUploadStore.getState().items[0].error).toBe("Destination folder not found");
    retryItem("a");
    await until(() => statusOf("a") === "done");
    expect(mockUploadOne.mock.calls[1][0].uploadKey).toEqual({ key: "the next one" });
  });

  // The backup turns a finished upload into a failed one when the server has
  // stored fewer bytes than the file has. Under the old key a retry would only
  // be told about that same file again.
  it("is used up once the file is stored", async () => {
    mockUploadOne.mockResolvedValue({ fileId: "file_short", sizeBytes: 7 });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await until(() => statusOf("a") === "done");
    useUploadStore.getState().patch("a", { status: "error", error: "size mismatch", fileId: undefined });
    retryItem("a");
    await until(() => statusOf("a") === "done");
    expect(mockUploadOne.mock.calls[0][0].uploadKey).toBeDefined();
    expect(mockUploadOne.mock.calls[1][0].uploadKey).toBeUndefined();
  });

  // The one-request way says no only after the whole file was sent, and an item
  // that waits for a slot is told no again and again.
  it("is not used while the item waits for a slot: it asks init first, until somebody taps Retry", async () => {
    const asked: boolean[] = [];
    mockUploadOne.mockImplementation(async (_i, _w, _p, opts) => {
      asked.push(opts.askFirst);
      if (asked.length <= 3) throw new Error(SLOTS_FULL);
      if (asked.length === 4) throw new Error("nope");
      return { fileId: "file_s", sizeBytes: null };
    });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await until(() => statusOf("a") === "error");
    retryItem("a");
    await until(() => statusOf("a") === "done");
    expect(asked).toEqual([false, true, true, true, false]);
  });
});

describe("an item taken off the queue while it is on its way", () => {
  it("ends its upload, and the others do not wait for it", async () => {
    usePacing.setState({ thermal: "fair", charging: false }); // one at a time
    mockUploadOne.mockImplementationOnce((_i, _w, _p, opts) => new Promise((_resolve, reject) => {
      // What a cut-off transfer says is not to be read as a failed connection.
      opts.signal.addEventListener("abort", () => reject(new NoAnswerError("The network connection was lost.", false)));
    })).mockResolvedValue({ fileId: "file_b", sizeBytes: null });
    useUploadStore.getState().enqueue([mk("a"), mk("b")]);
    startUploads();
    expect(mockUploadOne).toHaveBeenCalledTimes(1);

    useUploadStore.getState().remove("a");
    await until(() => statusOf("b") === "done");

    expect(useUploadStore.getState().items.map((i) => [i.id, i.status])).toEqual([["b", "done"]]);
    expect(useUploadBlock.getState().reason).toBeNull();
  });

  it("leaves the others on their way alone", async () => {
    const signals: Record<string, AbortSignal> = {};
    mockUploadOne.mockImplementation((item: UploadItem, _w, _p, opts) => new Promise((_resolve, reject) => {
      signals[item.id] = opts.signal;
      opts.signal.addEventListener("abort", () => reject(new Error("cut off")));
    }));
    useUploadStore.getState().enqueue([mk("a"), mk("b")]);
    startUploads();
    useUploadStore.getState().patch("b", { progress: 0.5 });
    useUploadStore.getState().remove("a");
    expect([signals.a.aborted, signals.b.aborted]).toEqual([true, false]);
    useUploadStore.getState().remove("b"); // ends the test's own upload
    await new Promise((r) => setTimeout(r, 10));
  });

  // Rows stay on the screen when they are done, and each one still watched for
  // would look through the whole queue at every step of the others.
  it("is not watched for any longer once it has ended, whichever way", async () => {
    const watching = new Set<() => void>();
    const { subscribe } = useUploadStore;
    const spy = jest.spyOn(useUploadStore, "subscribe").mockImplementation((listener) => {
      const stop = subscribe(listener);
      watching.add(stop);
      return () => { watching.delete(stop); stop(); };
    });
    mockUploadOne.mockResolvedValueOnce({ fileId: "file_a", sizeBytes: null }).mockRejectedValueOnce(new Error("nope"));
    useUploadStore.getState().enqueue([mk("a"), mk("b")]);
    startUploads();
    expect(watching.size).toBe(2);
    await until(() => statusOf("a") === "done" && statusOf("b") === "error");
    expect(watching.size).toBe(0);
    spy.mockRestore();
  });
});

describe("classifyUploadError", () => {
  // The words are in the phone's language, so the kind of error has to decide.
  it.each<[string, Error, string]>([
    ["a lost connection of the upload task", new NoAnswerError("Ağ isteği başarısız oldu", false), "transient"],
    ["a lost connection of the API client", new ApiError("Ağ isteği başarısız oldu", 0), "transient"],
    ["a file the phone can not read", new NoAnswerError("open failed: EACCES", true), "hard"],
    ["a server that failed, whatever it says", new UploadHttpError("Could not start the upload", 500), "transient"],
    ["the server's own words without a status", new UploadHttpError("Too large", null), "hard"],
    ["a server that is busy, asked through the API client", new ApiError("Workspace is being moved, retry shortly", 503), "transient"],
    ["uploads that are switched off", new ApiError("Back soon", 503, "surface_disabled"), "hard"],
    ["a refusal", new ApiError("version_conflict", 409), "hard"],
  ])("reads %s as it is meant", (_what, err, kind) => {
    expect(classifyUploadError(err.message, err)).toBe(kind);
  });
});

describe("isFatalUploadError", () => {
  const { isFatalUploadError } = require("./controller");
  it("classifies workspace-fatal errors", () => {
    expect(isFatalUploadError("Storage limit reached for this workspace")).toBe(true);
    expect(isFatalUploadError("You are not a member of this workspace")).toBe(true);
  });
  it("goes by the server's code where the words name no limit", () => {
    const { fatalReasonCode } = require("./controller");
    const full = "You've used 10 GB of 10 GB across all your workspaces. Empty the trash to free up space, or upgrade your plan for more storage.";
    expect(isFatalUploadError(full)).toBe(false); // the user's own upload: that file's
    for (const code of ["quota", "quota_exceeded"]) expect(isFatalUploadError(full, code)).toBe(true);
    for (const code of ["file_too_large", "forbidden_type", "busy", null]) expect(isFatalUploadError("no", code)).toBe(false);
    expect(classifyBackupUploadError(full, new ApiError(full, 400, "quota_exceeded"))).toBe("fatal");
    expect(fatalReasonCode(full)).toBe("storage_limit");
    expect(fatalReasonCode("This person's reserved space is full. Ask for more.")).toBe("storage_limit");
    expect(fatalReasonCode("Something else")).toBe("other");
  });
  it("does not classify transient/hard errors as fatal", () => {
    expect(isFatalUploadError("network dropped")).toBe(false);
    expect(isFatalUploadError("Upload failed (500)")).toBe(false);
  });
});

describe("adaptive concurrency", () => {
  it("respects the pacing cap (1 while warm on battery), still drains the queue", async () => {
    const { usePacing } = require("./pacing");
    usePacing.setState({ thermal: "fair", charging: false });
    let inFlight = 0;
    let peak = 0;
    mockUploadOne.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { fileId: "file_x", sizeBytes: null };
    });
    useUploadStore.getState().enqueue([mk("c1"), mk("c2"), mk("c3")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 100));
    expect(useUploadStore.getState().items.every((i) => i.status === "done")).toBe(true);
    expect(peak).toBe(1);
    usePacing.setState({ thermal: "nominal", charging: true });
  });

  it("starts nothing while cooling (cap 0)", async () => {
    const { usePacing } = require("./pacing");
    usePacing.setState({ thermal: "serious", charging: true });
    mockUploadOne.mockImplementation(async () => "file_x");
    useUploadStore.getState().enqueue([mk("h1")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items[0].status).toBe("queued");
    usePacing.setState({ thermal: "nominal", charging: true });
  });
});

describe("coalesced file-list invalidation", () => {
  it("refreshes once immediately, then coalesces a burst into one trailing refresh", async () => {
    const { __setInvalidateWindow } = require("./controller");
    __setInvalidateWindow(40);
    mockUploadOne.mockImplementation(async () => "file_x");
    useUploadStore.getState().enqueue([mk("i1"), mk("i2"), mk("i3"), mk("i4")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 15)); // all four settle inside the window
    // Two calls per invalidation, one per query root - what is coalesced is the
    // ROUND, not the roots inside it.
    const keys = () => (queryClient.invalidateQueries as jest.Mock).mock.calls.map(([a]) => a);
    expect(keys()).toEqual([{ queryKey: ["files"] }, { queryKey: ["library"] }]);
    await new Promise((r) => setTimeout(r, 60)); // trailing invalidation fires
    expect(keys()).toEqual([
      { queryKey: ["files"] }, { queryKey: ["library"] },
      { queryKey: ["files"] }, { queryKey: ["library"] },
    ]);
    __setInvalidateWindow(5000);
  });
});

describe("the server's byte count reaches the store", () => {
  it("records uploadedBytes so the backup completion handler can verify the upload", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { onP(1); return { fileId: "file_v", sizeBytes: 4096 }; });
    useUploadStore.getState().enqueue([mk("bk_a_1")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items[0]).toMatchObject({ status: "done", fileId: "file_v", uploadedBytes: 4096 });
  });

  it("leaves it unset when the server reported none, so nothing is compared against a guess", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { onP(1); return { fileId: "file_v", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("bk_b_1")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items[0].uploadedBytes).toBeUndefined();
  });
});

describe("Live Photo temp cleanup", () => {
  it("deletes the extracted video's cache copy once its upload is done", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { onP(1); return { fileId: "file_v", sizeBytes: null }; });
    useUploadStore.getState().enqueue([{ ...mk("a"), pairedTempUri: "file:///cache/dosya-live-photos/a.mov" }]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockDeleteAsync).toHaveBeenCalledWith("file:///cache/dosya-live-photos/a.mov", { idempotent: true });
  });

  it("touches nothing for an ordinary upload with no paired video", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { onP(1); return { fileId: "file_v", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockDeleteAsync).not.toHaveBeenCalled();
  });
});

describe("policy hold on backup items", () => {
  it("leaves bk_ items queued while held (cellular + wifiOnly) but still drains the user's own uploads", async () => {
    mockUploadOne.mockImplementation(async (_item, _ws, onP) => { onP(1); return { fileId: "file_h", sizeBytes: null }; });
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, wifiOnly: true } });
    usePacing.setState({ connected: true, onWifi: false });
    useUploadStore.getState().enqueue([mk("bk_photo_1"), mk("up_doc_1")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    const byId = Object.fromEntries(useUploadStore.getState().items.map((i) => [i.id, i.status]));
    expect(byId).toEqual({ bk_photo_1: "queued", up_doc_1: "done" });
    expect(mockUploadOne).toHaveBeenCalledTimes(1);

    // Wi-Fi returns: the pump picks the backup item up.
    usePacing.setState({ onWifi: true });
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items.find((i) => i.id === "bk_photo_1")?.status).toBe("done");
  });
});

// The backup engine's outcome table applies to its own items only: the
// user's picks in the dock keep the classification they have always had.
describe("backup items are classified by the engine's outcome table", () => {
  const bk = (id: string): UploadItem => ({ ...mk(id), id: `bk_${id}_1` });

  it("a 403 here is our own API saying no: hard for a backup item as for a user upload", () => {
    const err = new UploadHttpError("HTTP 403: Forbidden", 403);
    expect(classifyBackupUploadError("HTTP 403: Forbidden", err)).toBe("hard");
    expect(classifyUploadError("HTTP 403: Forbidden", err)).toBe("hard");
  });

  it("keeps the shared readings: the cap, the workspace-fatal markers, and a storage 5xx", () => {
    expect(classifyBackupUploadError("Too many uploads in progress")).toBe("cap");
    expect(classifyBackupUploadError("Storage limit reached")).toBe("fatal");
    expect(classifyBackupUploadError("HTTP 503", new UploadHttpError("HTTP 503", 503))).toBe("transient");
    expect(classifyBackupUploadError("task missing after relaunch")).toBe("transient");
    // Unknown is the file's problem for both.
    expect(classifyBackupUploadError("nope")).toBe("hard");
    expect(classifyUploadError("nope")).toBe("hard");
  });

  it("a refusal of one file's type or size fails that file only", () => {
    expect(classifyBackupUploadError("File type .raw is not allowed in this workspace")).toBe("hard");
    expect(classifyBackupUploadError("This file is too large")).toBe("hard");
  });

  it("a type the workspace does not take leaves the rest of the queue going, the user's uploads included", async () => {
    mockUploadOne.mockImplementation(async (item: UploadItem, _w: unknown, onP: (p: number) => void) => {
      if (item.id === "bk_raw_1") throw new ApiError("File type .raw is not allowed in this workspace", 400);
      onP(1);
      return { fileId: "f", sizeBytes: null };
    });
    useUploadStore.getState().enqueue([bk("raw"), bk("next"), mk("user")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 30));
    const byId = Object.fromEntries(useUploadStore.getState().items.map((i) => [i.id, i.status]));
    expect(byId).toMatchObject({ bk_raw_1: "error", bk_next_1: "done", user: "done" });
    expect(useUploadBlock.getState().reason).toBeNull();
  });

  it("no upload permission in the workspace is fatal, whatever the status", () => {
    const msg = "You don't have upload permission in this workspace";
    expect(classifyBackupUploadError(msg, new ApiError(msg, 403))).toBe("fatal");
  });

  it("a lost connection is transient in every language, and the outcome travels with the item", async () => {
    const err = new NoAnswerError("Die Verbindung wurde unterbrochen", false);
    expect(classifyBackupUploadError(err.message, err)).toBe("transient");
    __setUploadRetryDelay(1);
    mockUploadOne.mockRejectedValue(err);
    useUploadStore.getState().enqueue([bk("a")]);
    startUploads();
    for (let i = 0; i < 400 && useUploadStore.getState().items[0].status !== "error"; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(useUploadStore.getState().items[0]).toMatchObject({ status: "error", failure: { verdict: "wait" } });
    __setUploadRetryDelay(5000);
  });

  it("the pump retries a backup item on a storage 5xx but errors it at once on a 403", async () => {
    __setUploadRetryDelay(1);
    mockUploadOne.mockImplementation(async (item: UploadItem) => {
      if (item.id.startsWith("bk_")) throw new UploadHttpError("HTTP 503", 503);
      throw new UploadHttpError("HTTP 403: Forbidden", 403);
    });
    useUploadStore.getState().enqueue([bk("a"), mk("user")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 30));
    const items = useUploadStore.getState().items;
    expect(items.find((i) => i.id === "user")?.status).toBe("error");
    // Bounded retries, then an error: the backup item was retried, the user one was not.
    expect(mockUploadOne.mock.calls.filter((c) => (c[0] as UploadItem).id.startsWith("bk_")).length).toBeGreaterThan(1);
    expect(mockUploadOne.mock.calls.filter((c) => (c[0] as UploadItem).id === "user").length).toBe(1);
    __setUploadRetryDelay(5000);
  });
});

describe("drainPump", () => {
  const bk = (id: string): UploadItem => ({ ...mk(id), id: `bk_${id}_1` });
  afterEach(() => setBackupPumpDeadline(null));

  it("resolves at once with no backup item in flight", async () => {
    useUploadStore.getState().enqueue([mk("user")]); // the user's own upload does not count
    const start = Date.now();
    await drainPump(Date.now() + 10_000);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it("resolves once the last backup item leaves the queue", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { await new Promise((r) => setTimeout(r, 20)); onP(1); return { fileId: "f", sizeBytes: null }; });
    useUploadStore.getState().enqueue([bk("a"), bk("b")]);
    startUploads();
    await drainPump(Date.now() + 10_000);
    expect(useUploadStore.getState().items.every((i) => i.status === "done")).toBe(true);
  });

  it("resolves at the deadline with items still queued", async () => {
    useUploadStore.getState().enqueue([bk("a")]); // nothing pumps it
    const start = Date.now();
    await drainPump(start + 50);
    expect(Date.now() - start).toBeGreaterThanOrEqual(45);
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(useUploadStore.getState().items[0].status).toBe("queued");
  });

  it("a deadline already past resolves at once", async () => {
    useUploadStore.getState().enqueue([bk("a")]);
    const start = Date.now();
    await drainPump(start - 1);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it("past the backup pump's deadline, a queued item does not hold the drain: nothing would start it", async () => {
    // The pump put it back in the queue when the window closed while it was
    // asking the ledger; the orchestrator drops it, the drain must not wait.
    setBackupPumpDeadline(Date.now() - 1);
    useUploadStore.getState().enqueue([bk("a")]);
    const start = Date.now();
    await drainPump(Date.now() + 10_000);
    expect(Date.now() - start).toBeLessThan(500);
    expect(useUploadStore.getState().items[0].status).toBe("queued");
  });

  it("past the deadline, one still uploading is waited for", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { await new Promise((r) => setTimeout(r, 60)); onP(1); return { fileId: "f", sizeBytes: null }; });
    useUploadStore.getState().enqueue([bk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 5));
    expect(useUploadStore.getState().items[0].status).toBe("uploading");
    setBackupPumpDeadline(Date.now() - 1);
    await drainPump(Date.now() + 10_000);
    expect(useUploadStore.getState().items[0].status).toBe("done");
  });
});

describe("the backup pump deadline", () => {
  const bk = (id: string): UploadItem => ({ ...mk(id), id: `bk_${id}_1` });
  afterEach(() => setBackupPumpDeadline(null));

  it("starts no backup item past the deadline, while the user's own uploads still go", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { onP(1); return { fileId: "f", sizeBytes: null }; });
    setBackupPumpDeadline(Date.now() - 1);
    useUploadStore.getState().enqueue([bk("a"), mk("user")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    const items = useUploadStore.getState().items;
    expect(items.find((i) => i.id === "user")?.status).toBe("done");
    expect(items.find((i) => i.id.startsWith("bk_"))?.status).toBe("queued");
    expect(mockUploadOne).toHaveBeenCalledTimes(1);
  });

  it("lifting the deadline lets them go again", async () => {
    mockUploadOne.mockImplementation(async (_i, _w, onP) => { onP(1); return { fileId: "f", sizeBytes: null }; });
    setBackupPumpDeadline(Date.now() - 1);
    useUploadStore.getState().enqueue([bk("a")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 10));
    expect(useUploadStore.getState().items[0].status).toBe("queued");
    expect(isBackupPumpPastDeadline()).toBe(true);
    setBackupPumpDeadline(null); // nothing else kicks the pump
    await new Promise((r) => setTimeout(r, 20));
    expect(useUploadStore.getState().items[0].status).toBe("done");
  });
});

describe("a window that closes early", () => {
  afterEach(() => setBackupPumpDeadline(null));

  it("moves the deadline in force to now, and leaves a pump without one alone", () => {
    closeBackupPumpWindow();
    expect(isBackupPumpPastDeadline()).toBe(false); // the user's own run lifted it
    setBackupPumpDeadline(Date.now() + 60_000);
    expect(isBackupPumpPastDeadline()).toBe(false);
    closeBackupPumpWindow();
    expect(isBackupPumpPastDeadline()).toBe(true);
  });
});

describe("the overnight session's URLSession", () => {
  afterEach(() => setBackupForegroundSession(false));

  it("reaches backup items only, and only while it is on", async () => {
    mockUploadOne.mockImplementation(async () => ({ fileId: "f", sizeBytes: null }));
    const run = async (ids: string[]) => {
      mockUploadOne.mockClear();
      useUploadStore.setState({ items: [] });
      useUploadStore.getState().enqueue(ids.map((i) => mk(i)));
      startUploads();
      await new Promise((r) => setTimeout(r, 20));
      return Object.fromEntries(mockUploadOne.mock.calls.map((c) => [c[0].id, c[3].sessionType]));
    };
    expect(await run(["bk_a", "mine"])).toEqual({ bk_a: undefined, mine: undefined });
    setBackupForegroundSession(true);
    expect(await run(["bk_b", "mine2"])).toEqual({ bk_b: 1, mine2: undefined });
  });
});

describe("what the backup says when one of its uploads starts", () => {
  afterEach(() => { setBackupUploadStart(null); setBackupPumpDeadline(null); });

  it("an item whose window closed over the question goes back to the queue unsent", async () => {
    setBackupPumpDeadline(Date.now() + 10_000);
    setBackupUploadStart(async () => { closeBackupPumpWindow(); return () => {}; });
    useUploadStore.getState().enqueue([mk("bk_late")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockUploadOne).not.toHaveBeenCalled();
    expect(useUploadStore.getState().items).toMatchObject([{ id: "bk_late", status: "queued" }]);
  });

  it("an item it no longer wants is not sent, and the next one goes on; the user's own are not asked about", async () => {
    const asked: string[] = [];
    const moved = jest.fn();
    setBackupUploadStart(async (id) => {
      asked.push(id);
      if (id !== "bk_gone") return moved;
      useUploadStore.setState((s) => ({ items: s.items.filter((i) => i.id !== id) }));
      return null;
    });
    mockUploadOne.mockImplementation(async (_item, _ws, onP) => { onP(0.001); onP(1); return { fileId: "f", sizeBytes: null }; });
    useUploadStore.getState().enqueue([mk("bk_gone"), mk("bk_kept"), mk("own")]);
    startUploads();
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual(["bk_gone", "bk_kept"]);
    expect(mockUploadOne.mock.calls.map((c) => c[0].id).sort()).toEqual(["bk_kept", "own"]);
    expect(moved).toHaveBeenCalledTimes(2); // every progress, also one too small to show
    expect(useUploadStore.getState().items.map((i) => [i.id, i.status])).toEqual([["bk_kept", "done"], ["own", "done"]]);
  });
});
