interface Put { part: number; url: string; src: string; headers: Record<string, string> }
interface Answer { status: number; body: string }

/** What lies in the cache folder. */
const mockDisk = new Set<string>();
/** The server behind the upload task. Throwing means that no answer came. */
let mockServe: (put: Put) => Answer | Promise<Answer>;
const mockPuts: Put[] = [];
const mockCancel = jest.fn();
jest.mock("expo-file-system/legacy", () => ({
  EncodingType: { Base64: "base64" },
  FileSystemUploadType: { BINARY_CONTENT: 0 },
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  readAsStringAsync: jest.fn(async () => "b64chunk"),
  writeAsStringAsync: jest.fn(async (p: string) => { mockDisk.add(p); }),
  deleteAsync: jest.fn(async (p: string) => { mockDisk.delete(p); }),
  getInfoAsync: jest.fn(async (p: string) => ({ exists: mockDisk.has(p), isDirectory: false })),
  createUploadTask: jest.fn((url: string, src: string, opts: { headers: Record<string, string> }) => {
    let stop: (v: null) => void = () => {};
    const stopped = new Promise<null>((r) => { stop = r; });
    return {
      uploadAsync: async () => {
        const put = { part: Number(url.split("/").pop()), url, src, headers: opts.headers };
        mockPuts.push(put);
        return Promise.race([Promise.resolve().then(() => mockServe(put)), stopped]);
      },
      cancelAsync: async () => { mockCancel(); stop(null); },
    };
  }),
}));
// The native range copy. Absent by default: a binary from before it existed.
let mockNative = false;
const mockCopyRange = jest.fn(async (_src: string, _position: number, _length: number, target: string) => {
  if (mockNative) mockDisk.add(target);
  return mockNative;
});
jest.mock("../../modules/dosya-media-extras", () => ({ copyRange: (...a: Parameters<typeof mockCopyRange>) => mockCopyRange(...a) }));
jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn(), API_BASE_URL: "https://api.test" }));
const mockAuth = { token: "tok" as string | null, refresh: jest.fn() };
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => mockAuth.token, refreshSession: () => mockAuth.refresh() }));

import { planParts, remainingParts, uploadResumable, type ResumableSession } from "./resumable";
import { classifyUploadError } from "./controller";
import { usePacing } from "./pacing";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "@/backup/settings";
import type { UploadItem } from "@/upload/types";
import { ApiError, apiRequest } from "@/api";
import * as FileSystem from "expo-file-system/legacy";

const TEN_MB = 10 * 1024 * 1024;

function bigItem(over: Partial<UploadItem> = {}): UploadItem {
  return { id: "bk_v1_1", name: "v.mp4", uri: "file://v", size: 25 * 1024 * 1024, mime: "video/mp4", folderId: "f1", workspaceId: "w1", status: "queued", progress: 0, ...over };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const failure = (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error("should have failed"); }, (e) => e);
const calls = () => (apiRequest as jest.Mock).mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  jest.clearAllMocks();
  mockDisk.clear();
  mockPuts.length = 0;
  mockNative = false;
  mockServe = () => ({ status: 201, body: "{}" });
  mockAuth.token = "tok";
  mockAuth.refresh.mockReset();
  (apiRequest as jest.Mock).mockReset();
  usePacing.setState({ thermal: "nominal", charging: true, connected: true, onWifi: true, policyOverride: { wifi: false, charging: false } });
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
});

// A part read as base64 and written back cost about 90 MB of memory per 10 MB
// part on a Galaxy A06, enough with three uploads running to exhaust the Java
// heap (Sentry REACT-NATIVE-D).
describe("staging a part", () => {
  const init = { ok: true, session_id: "upl_1", upload_url: "/api/upload/upl_1", resumable: { part_size: TEN_MB, total_parts: 3, part_upload_url: "/api/upload/upl_1/part", complete_url: "/api/upload/upl_1/complete", status_url: "/api/upload/upl_1/status" } };
  const answer = () => (apiRequest as jest.Mock)
    .mockResolvedValueOnce(init)
    .mockResolvedValueOnce({ ok: true, uploaded_parts: [1, 2], total_parts: 3 })
    .mockResolvedValueOnce({ ok: true, file: { id: "file_big" } });

  it("copies the range natively and never reads it into JavaScript", async () => {
    mockNative = true;
    answer();
    await uploadResumable(bigItem(), "w1", () => {});
    expect(mockCopyRange).toHaveBeenCalledWith("file://v", 2 * TEN_MB, 5 * 1024 * 1024, "file:///cache/bk_part_bk_v1_1_3");
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
    expect(mockPuts.map((p) => p.src)).toEqual(["file:///cache/bk_part_bk_v1_1_3"]);
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  });

  it("stages the part the old way when the native copy is not there or fails", async () => {
    answer();
    await uploadResumable(bigItem(), "w1", () => {});
    expect(FileSystem.readAsStringAsync).toHaveBeenCalledWith("file://v", { encoding: "base64", position: 2 * TEN_MB, length: 5 * 1024 * 1024 });
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith("file:///cache/bk_part_bk_v1_1_3", "b64chunk", { encoding: "base64" });
    expect(mockPuts).toHaveLength(1);
  });
});

describe("planParts / remainingParts (pure)", () => {
  it("splits into 1-indexed 10MB parts with a short final part", () => {
    const plan = planParts(25 * 1024 * 1024, TEN_MB);
    expect(plan).toEqual([
      { partNumber: 1, position: 0, length: TEN_MB },
      { partNumber: 2, position: TEN_MB, length: TEN_MB },
      { partNumber: 3, position: 2 * TEN_MB, length: 5 * 1024 * 1024 },
    ]);
  });
  it("filters out already-uploaded part numbers", () => {
    const plan = planParts(25 * 1024 * 1024, TEN_MB);
    expect(remainingParts(plan, [1, 2]).map((p) => p.partNumber)).toEqual([3]);
  });
});

describe("uploadResumable", () => {
  it("inits, PUTs each remaining part, completes, and returns file.id", async () => {
    (apiRequest as jest.Mock)
      .mockResolvedValueOnce({ ok: true, session_id: "upl_1", upload_url: "/api/upload/upl_1", resumable: { part_size: TEN_MB, total_parts: 3, part_upload_url: "/api/upload/upl_1/part", complete_url: "/api/upload/upl_1/complete", status_url: "/api/upload/upl_1/status" } }) // init
      .mockResolvedValueOnce({ ok: true, uploaded_parts: [1], total_parts: 3 }) // status (part 1 already done)
      .mockResolvedValueOnce({ ok: true, file: { id: "file_big" } }); // complete

    const progress: number[] = [];
    const id = await uploadResumable(bigItem(), "w1", (p) => progress.push(p));

    expect(id).toBe("file_big");
    // parts 2 and 3 uploaded (part 1 skipped by resume)
    expect(mockPuts.map((p) => p.url)).toEqual([
      "https://api.test/api/upload/upl_1/part/2",
      "https://api.test/api/upload/upl_1/part/3",
    ]);
    expect(progress[progress.length - 1]).toBeCloseTo(1, 5);
    // temp part files cleaned up
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(2);
  });

  // Photo backup names its uploads `bk_<asset.id>_<n>`, and an iOS Photos id is
  // "<UUID>/L0/001". Used raw, the slashes put each part's temp file inside
  // directories that do not exist, and every video over 50 MB failed with
  // "Calling the 'writeAsStringAsync' function has failed".
  it("keeps each part's temp file directly in the cache for an iOS asset id", async () => {
    const savedSession: ResumableSession = {
      sessionId: "upl_ios",
      partSize: TEN_MB,
      partUploadUrl: "/api/upload/upl_ios/part",
      statusUrl: "/api/upload/upl_ios/status",
      completeUrl: "/api/upload/upl_ios/complete",
    };
    const item: UploadItem = {
      id: "bk_ED7AC36B-A150-4C38-BB8C-B6D696F4F2ED/L0/001_3", name: "IMG_2974.MOV", uri: "file://mov",
      size: TEN_MB, mime: "video/quicktime", folderId: "f1", workspaceId: "w1", status: "queued", progress: 0,
    };
    (apiRequest as jest.Mock)
      .mockResolvedValueOnce({ ok: true, uploaded_parts: [], total_parts: 1 })
      .mockResolvedValueOnce({ ok: true, file: { id: "file_mov" } });

    await uploadResumable(item, "w1", () => {}, { savedSession });

    const written = (FileSystem.writeAsStringAsync as jest.Mock).mock.calls.map((c) => c[0] as string);
    expect(written).toHaveLength(1);
    expect(written[0].startsWith("file:///cache/")).toBe(true);
    expect(written[0].slice("file:///cache/".length)).not.toContain("/");
    // The upload and the cleanup use the same path that was written.
    expect(mockPuts[0].src).toBe(written[0]);
    expect((FileSystem.deleteAsync as jest.Mock).mock.calls[0][0]).toBe(written[0]);
  });

  it("resumes with a saved session - skips init entirely, PUTs only the remaining part, and completes", async () => {
    // A 2-part file (20MB @ 10MB parts). status_url says part 1 is already
    // stored server-side from a prior killed run - only part 2 should PUT.
    const savedSession: ResumableSession = {
      sessionId: "upl_resume",
      partSize: TEN_MB,
      partUploadUrl: "/api/upload/upl_resume/part",
      statusUrl: "/api/upload/upl_resume/status",
      completeUrl: "/api/upload/upl_resume/complete",
    };
    const item: UploadItem = { id: "bk_v2_1", name: "v.mp4", uri: "file://v2", size: 2 * TEN_MB, mime: "video/mp4", folderId: "f1", workspaceId: "w1", status: "queued", progress: 0 };

    (apiRequest as jest.Mock)
      .mockResolvedValueOnce({ ok: true, uploaded_parts: [1], total_parts: 2 }) // status
      .mockResolvedValueOnce({ ok: true, file: { id: "file_resumed" } }); // complete

    const onSession = jest.fn(async () => {});
    const id = await uploadResumable(item, "w1", () => {}, { savedSession, onSession });

    expect(id).toBe("file_resumed");
    // Reused the saved session - onSession (which persists a *new* session)
    // must never fire, and /api/upload/init must never be called.
    expect(onSession).not.toHaveBeenCalled();
    expect(calls()).not.toContain("/api/upload/init");
    // Only the remaining part (2) is PUT - part 1 is skipped by real resume.
    expect(mockPuts.map((p) => p.url)).toEqual([
      "https://api.test/api/upload/upl_resume/part/2",
    ]);
  });

  it("rejects on a part upload failure and still cleans up that part's temp file", async () => {
    (apiRequest as jest.Mock)
      .mockResolvedValueOnce({ ok: true, session_id: "upl_2", upload_url: "/api/upload/upl_2", resumable: { part_size: TEN_MB, total_parts: 3, part_upload_url: "/api/upload/upl_2/part", complete_url: "/api/upload/upl_2/complete", status_url: "/api/upload/upl_2/status" } }) // init
      .mockResolvedValueOnce({ ok: true, uploaded_parts: [], total_parts: 3 }); // status - nothing uploaded yet

    mockServe = () => ({ status: 500, body: "" });

    // The WORDING is load-bearing, not cosmetic: the upload controller decides
    // whether to retry by matching markers against the message, and one of them
    // is "upload failed (5". A 5xx on part 1 of a 13-part video has to be
    // retryable, or one blip on a mobile network fails the whole file for good.
    const err = await uploadResumable(bigItem(), "w1", () => {}).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("Part 1 upload failed (500)");
    // The marker itself, spelled out: this is what the controller matches on.
    expect((err as Error).message.toLowerCase()).toContain("upload failed (5");
    // finally-block cleanup still ran for the failed part's temp file.
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  });
});

describe("parts at once", () => {
  const session: ResumableSession = {
    sessionId: "upl_1", partSize: TEN_MB,
    partUploadUrl: "/api/upload/upl_1/part", statusUrl: "/api/upload/upl_1/status", completeUrl: "/api/upload/upl_1/complete",
  };
  const FIVE_PARTS = 45 * 1024 * 1024;
  const partFiles = () => [...mockDisk].filter((p) => p.includes("bk_part_"));

  /** A server that keeps every part waiting until the test answers it. */
  function hold() {
    const waiting = new Map<number, (a: Answer) => void>();
    mockServe = (put) => new Promise<Answer>((r) => { waiting.set(put.part, r); });
    return {
      parts: () => [...waiting.keys()].sort((a, b) => a - b),
      answer: async (part: number, status = 201) => {
        waiting.get(part)!({ status, body: "{}" });
        waiting.delete(part);
        await flush();
      },
    };
  }

  /**
   * What the server says about a session. `has_multipart` is about a part that
   * is up: it is false for a new session, also for one that init has prepared.
   */
  const statusAnswer = (uploaded: number[] = [], status = uploaded.length > 0 ? "uploading" : "pending") => (
    { ok: true, status, uploaded_parts: uploaded, total_parts: 5, has_multipart: uploaded.length > 0 }
  );

  /** Start a file of five parts, of which the server already has `uploaded`. `prepared` is what init said about it. */
  async function start(opts: { uploaded?: number[]; prepared?: boolean; status?: string; session?: Partial<ResumableSession>; item?: Partial<UploadItem>; signal?: AbortSignal } = {}) {
    (apiRequest as jest.Mock).mockImplementation(async (path: string) => (
      path === session.statusUrl ? statusAnswer(opts.uploaded, opts.status) : { ok: true, file: { id: "file_big" } }
    ));
    const progress: number[] = [];
    const sent = uploadResumable(bigItem({ size: FIVE_PARTS, ...opts.item }), "w1", (p) => progress.push(p), { savedSession: { ...session, ...(opts.prepared ? { parallelParts: true } : {}), ...opts.session }, signal: opts.signal });
    sent.catch(() => {});
    await flush();
    return { sent, progress };
  }

  beforeEach(() => { mockNative = true; });

  it("sends part 1 alone, then two at once, and completes after the last one", async () => {
    const server = hold();
    const { sent, progress } = await start();
    expect(server.parts()).toEqual([1]);
    expect(partFiles()).toHaveLength(1);
    await server.answer(1);
    expect(server.parts()).toEqual([2, 3]);
    expect(partFiles()).toHaveLength(2);
    await server.answer(3); // the answers need not come in order
    expect(server.parts()).toEqual([2, 4]);
    await server.answer(2);
    await server.answer(4);
    expect(server.parts()).toEqual([5]);
    expect(calls()).not.toContain(session.completeUrl);
    await server.answer(5);
    await expect(sent).resolves.toBe("file_big");
    expect(calls().filter((p) => p === session.completeUrl)).toHaveLength(1);
    expect(mockPuts.map((p) => p.part).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(progress).toEqual([0.2, 0.4, 0.6, 0.8, 1]);
    expect(partFiles()).toEqual([]);
  });

  it("starts with two when the server has prepared the upload", async () => {
    const server = hold();
    await start({ prepared: true });
    expect(server.parts()).toEqual([1, 2]);
  });

  it("sends part 1 alone again when the server has given up the session, and with it what it had prepared", async () => {
    const server = hold();
    await start({ prepared: true, status: "failed" });
    expect(server.parts()).toEqual([1]);
  });

  it("takes that word from init for a session of its own, and stores it with the session", async () => {
    const server = hold();
    const onSession = jest.fn(async () => {});
    (apiRequest as jest.Mock)
      .mockResolvedValueOnce({ ok: true, session_id: "upl_1", upload_url: "/u", resumable: { part_size: TEN_MB, total_parts: 5, part_upload_url: session.partUploadUrl, complete_url: session.completeUrl, status_url: session.statusUrl, parallel_parts: true } })
      .mockResolvedValueOnce(statusAnswer());
    uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", () => {}, { onSession }).catch(() => {});
    await flush();
    expect(onSession).toHaveBeenCalledWith({ ...session, fileSize: FIVE_PARTS, parallelParts: true });
    expect(server.parts()).toEqual([1, 2]);
  });

  it("starts with two when a part is already up, and counts none twice", async () => {
    const server = hold();
    // The server lists a part twice when it was sent twice.
    const { sent, progress } = await start({ uploaded: [1, 1] });
    expect(server.parts()).toEqual([2, 3]);
    for (const n of [2, 3, 4, 5]) await server.answer(n);
    await sent;
    expect(progress).toEqual([0.4, 0.6, 0.8, 1]);
  });

  it("only completes when every part is already up", async () => {
    const { sent } = await start({ uploaded: [1, 2, 3, 4, 5] });
    await expect(sent).resolves.toBe("file_big");
    expect(mockPuts).toHaveLength(0);
  });

  // The other way to stage a part takes it through JavaScript.
  it("sends one after the other when the native copy does not work here", async () => {
    mockNative = false;
    const server = hold();
    const { sent } = await start({ prepared: true });
    for (const n of [1, 2, 3, 4, 5]) {
      expect(server.parts()).toEqual([n]);
      expect(FileSystem.readAsStringAsync).toHaveBeenCalledTimes(n);
      await server.answer(n);
    }
    await expect(sent).resolves.toBe("file_big");
  });

  it("lets the other part end before it takes one through JavaScript", async () => {
    const server = hold();
    const { sent } = await start({ uploaded: [1] });
    mockNative = false; // no room for the next copy, say
    await server.answer(2);
    expect(server.parts()).toEqual([3]);
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    await server.answer(3);
    expect(FileSystem.readAsStringAsync).toHaveBeenCalledTimes(1);
    expect(server.parts()).toEqual([4]);
    mockNative = true;
    await server.answer(4);
    await server.answer(5);
    await expect(sent).resolves.toBe("file_big");
  });

  it("goes down to one part while uploads are slowed down, and back up", async () => {
    const server = hold();
    const { sent } = await start({ uploaded: [1] });
    expect(server.parts()).toEqual([2, 3]);
    usePacing.setState({ thermal: "fair", charging: false });
    await server.answer(2);
    expect(server.parts()).toEqual([3]);
    usePacing.setState({ thermal: "nominal" });
    await server.answer(3);
    expect(server.parts()).toEqual([4, 5]);
    await server.answer(4);
    await server.answer(5);
    await sent;
  });

  it("sends the last parts of a backup one at a time off Wi-Fi, and the user's own file as before", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, wifiOnly: true } });
    usePacing.setState({ onWifi: false });
    const server = hold();
    await start({ uploaded: [1] });
    expect(server.parts()).toEqual([2]);
    mockPuts.length = 0;
    const own = hold();
    await start({ uploaded: [1], item: { id: "up_7_7000" } });
    expect(own.parts()).toEqual([2, 3]);
  });

  it("starts no further part after one has failed, lets the running one end, and says why", async () => {
    const server = hold();
    const { sent, progress } = await start({ uploaded: [1] });
    let settled = false;
    sent.catch(() => {}).finally(() => { settled = true; });
    await server.answer(2, 503);
    expect(server.parts()).toEqual([3]);
    expect(settled).toBe(false);
    await server.answer(3);
    const e = await failure(sent);
    expect(e.message).toBe("Part 2 upload failed (503)");
    expect(classifyUploadError(e.message, e)).toBe("transient");
    expect(mockPuts.map((p) => p.part)).toEqual([2, 3]);
    expect(calls()).not.toContain(session.completeUrl);
    // The part that ended is up, and the next try goes on from there.
    expect(progress).toEqual([0.4]);
    expect(partFiles()).toEqual([]);
  });

  it("does not send a part that was still being copied when the other one failed", async () => {
    const server = hold();
    const copy = mockCopyRange.getMockImplementation()!;
    mockCopyRange.mockImplementationOnce(copy).mockImplementationOnce(async (...a) => {
      await flush();
      await server.answer(2, 500);
      mockServe = () => ({ status: 201, body: "{}" }); // for a part that should not come
      return copy(...a);
    });
    const { sent } = await start({ uploaded: [1] });
    expect((await failure(sent)).message).toBe("Part 2 upload failed (500)");
    expect(mockCopyRange).toHaveBeenCalledTimes(2);
    expect(mockPuts.map((p) => p.part)).toEqual([2]);
    expect(partFiles()).toEqual([]);
  });

  it("ends both parts when the upload is cancelled, and starts nothing else", async () => {
    const server = hold();
    const abort = new AbortController();
    const { sent } = await start({ uploaded: [1], signal: abort.signal });
    expect(server.parts()).toEqual([2, 3]);
    abort.abort();
    expect(await failure(sent)).toMatchObject({ name: "UploadCancelledError" });
    expect(mockCancel).toHaveBeenCalledTimes(2);
    expect(mockPuts).toHaveLength(2);
    expect(calls()).not.toContain(session.completeUrl);
    expect(partFiles()).toEqual([]);
  });

  it("does not make the file when it was cancelled right after the last part", async () => {
    const abort = new AbortController();
    (apiRequest as jest.Mock).mockImplementation(async (path: string) => (
      path === session.statusUrl ? statusAnswer([1, 2, 3, 4]) : { ok: true, file: { id: "file_big" } }
    ));
    const sent = uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", (p) => { if (p === 1) abort.abort(); }, { savedSession: session, signal: abort.signal });
    expect(await failure(sent)).toMatchObject({ name: "UploadCancelledError" });
    expect(mockPuts.map((p) => p.part)).toEqual([5]);
    expect(calls()).not.toContain(session.completeUrl);
  });

  it("does not take a part through JavaScript once the upload is cancelled", async () => {
    const abort = new AbortController();
    mockCopyRange.mockImplementationOnce(async () => { abort.abort(); return false; });
    const { sent } = await start({ signal: abort.signal });
    expect(await failure(sent)).toMatchObject({ name: "UploadCancelledError" });
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    expect(mockPuts).toHaveLength(0);
  });

  it("asks nothing of the server when it was cancelled before it began", async () => {
    const abort = new AbortController();
    abort.abort();
    expect(await failure(uploadResumable(bigItem(), "w1", () => {}, { signal: abort.signal }))).toMatchObject({ name: "UploadCancelledError" });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it("does not fail for a part file that can not be deleted", async () => {
    (FileSystem.deleteAsync as jest.Mock).mockRejectedValueOnce(new Error("busy"));
    const { sent } = await start();
    await expect(sent).resolves.toBe("file_big");
  });

  it("reports a source that can not be read, once the running part has ended", async () => {
    const server = hold();
    const { sent } = await start({ uploaded: [1] });
    mockNative = false;
    (FileSystem.readAsStringAsync as jest.Mock).mockRejectedValueOnce(new Error("File not readable"));
    await server.answer(2);
    await server.answer(3);
    expect((await failure(sent)).message).toBe("File not readable");
    expect(server.parts()).toEqual([]);
    expect(partFiles()).toEqual([]);
  });

  it("does not take a part through JavaScript once the other one has failed", async () => {
    const server = hold();
    const { sent } = await start({ uploaded: [1] });
    mockNative = false;
    await server.answer(2);
    await server.answer(3, 500);
    expect((await failure(sent)).message).toBe("Part 3 upload failed (500)");
    expect(FileSystem.readAsStringAsync).not.toHaveBeenCalled();
    expect(mockPuts).toHaveLength(2);
  });

  // The server deletes a session a week after its last part.
  it("opens a new session when the stored one is gone, if there is somebody to store it", async () => {
    const gone = () => { throw new ApiError("Upload session not found", 404); };
    const fresh = { part_size: TEN_MB, total_parts: 5, part_upload_url: "/new/part", complete_url: "/new/complete", status_url: "/new/status" };
    (apiRequest as jest.Mock).mockImplementation(async (path: string) => {
      if (path === session.statusUrl) return gone();
      if (path === "/api/upload/init") return { ok: true, session_id: "upl_2", upload_url: "/u", resumable: fresh };
      return path === "/new/status" ? { ok: true, uploaded_parts: [], total_parts: 5 } : { ok: true, file: { id: "file_new" } };
    });
    const onSession = jest.fn(async () => {});
    await expect(uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", () => {}, { savedSession: session, onSession })).resolves.toBe("file_new");
    expect(onSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "upl_2" }));
    expect(mockPuts.every((p) => p.url.startsWith("https://api.test/new/part/"))).toBe(true);

    // The manual queue drops the session itself and starts over on the next
    // try: only it knows which file a new version is for.
    mockPuts.length = 0;
    mockServe = () => ({ status: 404, body: "{}" });
    const e = await failure(uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", () => {}, { savedSession: session }));
    expect(e.message).toBe("Part 1 upload failed (404)");
    expect(mockPuts.map((p) => p.url)).toEqual(["https://api.test/api/upload/upl_1/part/1"]);
  });

  // Storage was full when the parts were to be put together: the server threw
  // them away, but still lists them.
  describe("a stored session whose parts the server has thrown away", () => {
    const over = () => new ApiError("Upload session is no longer available - start the upload again", 404, "upload_session_gone");
    const fresh = { part_size: TEN_MB, total_parts: 5, part_upload_url: "/new/part", complete_url: "/new/complete", status_url: "/new/status" };
    const serve = (newComplete: () => unknown, oldComplete: () => unknown = () => { throw over(); }) => {
      (apiRequest as jest.Mock).mockImplementation(async (path: string) => {
        if (path === session.statusUrl) return statusAnswer([1, 2, 3, 4, 5], "failed");
        if (path === session.completeUrl) return oldComplete();
        if (path === "/api/upload/init") return { ok: true, session_id: "upl_2", upload_url: "/u", resumable: fresh };
        return path === "/new/status" ? statusAnswer() : newComplete();
      });
    };
    const inits = () => calls().filter((c) => c === "/api/upload/init").length;
    const resume = (onSession = jest.fn(async () => {})) => (
      uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", () => {}, { savedSession: session, onSession })
    );

    it("is replaced by a new one, which sends every part", async () => {
      serve(() => ({ ok: true, file: { id: "file_new" } }));
      const onSession = jest.fn(async () => {});
      await expect(resume(onSession)).resolves.toBe("file_new");
      expect(onSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "upl_2" }));
      expect(mockPuts.map((p) => p.url)).toEqual([1, 2, 3, 4, 5].map((n) => `https://api.test/new/part/${n}`));
    });

    it("is replaced once: the end of the new one is the answer", async () => {
      const error = over();
      serve(() => { throw error; });
      expect(await failure(resume())).toBe(error);
      expect(inits()).toBe(1);
    });

    it("is kept when the server was only busy", async () => {
      const busy = new ApiError("Storage is busy", 503);
      serve(() => null, () => { throw busy; });
      expect(await failure(resume())).toBe(busy);
      expect(inits()).toBe(0);
    });
  });

  // Without the answer every part would go up again, those that are up included.
  it.each([
    ["is out of reach", new ApiError("Network request failed", 0)],
    ["is moving the workspace", new ApiError("Workspace is being moved, retry shortly", 503)],
  ])("sends nothing while the server %s and nobody knows which parts are up, and goes on from them later", async (_what, error) => {
    let reachable = false;
    (apiRequest as jest.Mock).mockImplementation(async (path: string) => {
      if (path !== session.statusUrl) return { ok: true, file: { id: "file_big" } };
      if (!reachable) throw error;
      return { ok: true, status: "uploading", uploaded_parts: [1, 2, 3], total_parts: 5 };
    });
    const onSession = jest.fn(async () => {});
    const upload = () => uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", () => {}, { savedSession: session, onSession });

    expect(await failure(upload())).toBe(error);
    expect(mockPuts).toEqual([]);

    reachable = true;
    await expect(upload()).resolves.toBe("file_big");
    expect(mockPuts.map((p) => p.part)).toEqual([4, 5]);
    expect(calls()).not.toContain("/api/upload/init");
    expect(onSession).not.toHaveBeenCalled();
  });

  it("takes the stored file when only the answer to the completion was lost", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, status: "complete", uploaded_parts: [], total_parts: 5, file_id: "file_big" });
    const progress: number[] = [];
    await expect(uploadResumable(bigItem({ size: FIVE_PARTS }), "w1", (p) => progress.push(p), { savedSession: session })).resolves.toBe("file_big");
    expect(calls()).toEqual([session.statusUrl]);
    expect(mockPuts).toEqual([]);
    expect(progress).toEqual([1]);
  });

  it("cuts the parts by the size the session was opened with", async () => {
    const { sent } = await start({ session: { fileSize: FIVE_PARTS }, item: { size: 100 } });
    await sent;
    expect(mockPuts.map((p) => p.part)).toEqual([1, 2, 3, 4, 5]);
    expect(mockCopyRange).toHaveBeenLastCalledWith("file://v", 4 * TEN_MB, 5 * 1024 * 1024, expect.any(String));
  });

  describe("a sign-in that runs out on the way", () => {
    const refuse = (token: string) => (put: Put): Answer => (put.headers.Authorization === `Bearer ${token}` ? { status: 401, body: "{}" } : { status: 201, body: "{}" });

    it("is renewed for both parts, which then go up again", async () => {
      mockServe = refuse("tok");
      mockAuth.refresh.mockImplementation(async () => { await flush(); mockAuth.token = "tok_2"; return "refreshed"; });
      const { sent } = await start({ uploaded: [1] });
      await expect(sent).resolves.toBe("file_big");
      expect(mockPuts.map((p) => `${p.headers.Authorization}: ${p.part}`).sort()).toEqual([
        "Bearer tok: 2", "Bearer tok: 3", "Bearer tok_2: 2", "Bearer tok_2: 3", "Bearer tok_2: 4", "Bearer tok_2: 5",
      ]);
    });

    it("is read for each part, so that a new one is used at once", async () => {
      const server = hold();
      await start();
      mockAuth.token = "tok_2"; // renewed by another request
      await server.answer(1);
      expect(mockPuts.map((p) => p.headers.Authorization)).toEqual(["Bearer tok", "Bearer tok_2", "Bearer tok_2"]);
      expect(mockAuth.refresh).not.toHaveBeenCalled();
    });

    it("ends the upload when it can not be renewed", async () => {
      mockServe = refuse("tok");
      mockAuth.refresh.mockResolvedValue("rejected");
      const { sent } = await start();
      const e = await failure(sent);
      expect(e.message).toBe("Part 1 upload failed (401)");
      expect(classifyUploadError(e.message, e)).toBe("hard");
      expect(mockPuts).toHaveLength(1);
    });

    it("is tried again later when the server could not be asked", async () => {
      mockServe = refuse("tok");
      mockAuth.refresh.mockResolvedValue("unavailable");
      const { sent } = await start();
      const e = await failure(sent);
      expect(classifyUploadError(e.message, e)).toBe("transient");
    });
  });
});

describe("a deadline", () => {
  const init = { ok: true, session_id: "upl_1", upload_url: "/u", resumable: { part_size: TEN_MB, total_parts: 3, part_upload_url: "/part", complete_url: "/complete", status_url: "/status" } };

  it("starts no part past it, lets the one on its way finish, and does not complete the upload", async () => {
    (apiRequest as jest.Mock).mockResolvedValueOnce(init).mockResolvedValueOnce({ ok: true, uploaded_parts: [], total_parts: 3 });
    let deadline = Number.POSITIVE_INFINITY;
    mockServe = () => { deadline = 0; return { status: 201, body: "{}" }; }; // the window closes during part 1
    const progress: number[] = [];
    const e = await failure(uploadResumable(bigItem(), "w1", (p) => progress.push(p), { deadlineAt: () => deadline }));
    expect(e.name).toBe("UploadWindowClosedError");
    expect(mockPuts.map((p) => p.part)).toEqual([1]);
    expect(progress).toEqual([1 / 3]);
    expect(calls()).not.toContain("/complete");
    expect(mockDisk.size).toBe(0);
  });

  it("still completes when every part was up before it", async () => {
    (apiRequest as jest.Mock).mockResolvedValueOnce(init).mockResolvedValueOnce({ ok: true, uploaded_parts: [1, 2, 3], total_parts: 3 }).mockResolvedValueOnce({ ok: true, file: { id: "file_big" } });
    await expect(uploadResumable(bigItem(), "w1", () => {}, { deadlineAt: () => 0 })).resolves.toBe("file_big");
  });
});
