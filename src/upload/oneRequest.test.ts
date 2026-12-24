const mockMem = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => (mockMem.has(k) ? mockMem.get(k)! : null)),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockMem.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockMem.delete(k); }),
}));
const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({
  ...jest.requireActual("@/api"),
  apiRequest: (...a: unknown[]) => mockApiRequest(...a),
  API_BASE_URL: "https://api.dosya.dev",
}));
const mockAuth = { token: "tok_1" as string | null, refresh: jest.fn() };
jest.mock("@/auth/authStore", () => ({
  getAccessToken: () => mockAuth.token,
  refreshSession: () => mockAuth.refresh(),
}));
jest.mock("./resumable", () => ({ uploadResumable: jest.fn(async () => "file_big") }));
/** What the phone says about its connection. */
const mockNetwork = jest.fn();
jest.mock("expo-network", () => ({ ...jest.requireActual("expo-network"), getNetworkStateAsync: () => mockNetwork(), addNetworkStateListener: jest.fn() }));

interface Put { url: URL; src: string; headers: Record<string, string>; size: number }
interface Answer { status: number; body: string; headers?: Record<string, string> }

/** The files on the phone: what a look at the disk says about them. */
const mockDisk = new Map<string, { size?: number; modificationTime?: number }>();
/** Files the network layer can not open, as an iOS Photos path sometimes is. */
const mockUnreadable = new Set<string>();
/** The server behind the network layer. Throwing means that no answer came. */
let mockServe: (put: Put) => Answer | Promise<Answer>;
const mockPuts: Put[] = [];
const mockCancel = jest.fn();
/** The queue file. */
const mockText = new Map<string, string>();
jest.mock("expo-file-system/legacy", () => ({
  FileSystemUploadType: { BINARY_CONTENT: "BINARY_CONTENT" },
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  copyAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => { mockDisk.set(to, { ...mockDisk.get(from) }); }),
  deleteAsync: jest.fn(async (p: string) => { mockDisk.delete(p); }),
  readAsStringAsync: jest.fn(async (p: string) => { if (!mockText.has(p)) throw new Error("ENOENT"); return mockText.get(p)!; }),
  writeAsStringAsync: jest.fn(async (p: string, v: string) => { mockText.set(p, v); }),
  getInfoAsync: jest.fn(async (p: string) => (mockDisk.has(p) ? { exists: true, isDirectory: false, uri: p, ...mockDisk.get(p) } : { exists: false, isDirectory: false })),
  createUploadTask: jest.fn((url: string, src: string, opts: { headers: Record<string, string> }, onSent: (p: object) => void) => {
    let stop: (v: null) => void = () => {};
    const stopped = new Promise<null>((r) => { stop = r; });
    return {
      uploadAsync: async () => {
        if (mockUnreadable.has(src)) throw new Error("Error Domain=NSURLErrorDomain Code=-1 \"unknown error\"");
        const size = mockDisk.get(src)?.size ?? 0;
        onSent({ totalBytesSent: size / 2, totalBytesExpectedToSend: size });
        onSent({ totalBytesSent: size, totalBytesExpectedToSend: size });
        const put = { url: new URL(url), src, headers: opts.headers, size };
        mockPuts.push(put);
        return Promise.race([Promise.resolve().then(() => mockServe(put)), stopped]);
      },
      cancelAsync: async () => { mockCancel(); stop(null); },
    };
  }),
}));

import * as FS from "expo-file-system/legacy";
import { ApiError, contextHeaders } from "@/api";
import { useMaintenanceStore } from "@/ui/maintenanceStore";
import { DEVICE_ID_HEADER, ensureDeviceId } from "@/lib/deviceId";
import { classifyUploadError, retryItem, startUploads } from "./controller";
import { hydrateUploadQueue, persistUploadQueue, resumeUploadQueue, __resetUploadQueuePersistence } from "./persist";
import { uploadResumable } from "./resumable";
import { uploadOne, __resetDirectCapability } from "./runner";
import { useUploadStore } from "./store";
import type { UploadItem } from "./types";
import type { UploadKey } from "./uploadKey";

const MB = 1024 * 1024;
const PICKED = "file:///cache/ImagePicker/p.jpg";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY = "X-Dosya-Idempotency-Key";

const item: UploadItem = {
  id: "up_1", name: "p.jpg", uri: PICKED, size: 100, mime: "image/jpeg", folderId: "fold1", workspaceId: "w1", status: "uploading", progress: 0,
};

/** An answer of the one-request door. The names arrive in lower case, as the network layer hands them over. */
const door = (status: number, body: unknown, headers: Record<string, string> = {}): Answer => ({
  status, body: JSON.stringify(body), headers: { "x-dosya-upload": "one-shot", ...headers },
});

/**
 * The door as the server runs it: it stores a file under its key, answers a
 * repeat with the file that is already there, and says so while the first try
 * is still running.
 */
class Door {
  files: { id: string; name: string; size: number }[] = [];
  private keys = new Map<string, { what: string; answer?: string }>();
  /** Store what arrives but let the answer get lost on the way back. */
  loseAnswer = 0;
  serve = (put: Put): Answer => {
    const key = put.headers[KEY]!;
    const q = put.url.searchParams;
    const what = JSON.stringify([q.get("workspace_id"), q.get("folder_id"), q.get("file_name"), put.size]);
    const known = this.keys.get(key);
    if (known && known.what !== what) return door(409, { ok: false, error: "This idempotency key was already used for a different file. Send a new key.", code: "idempotency_key_reused" });
    if (known?.answer) return { status: 200, body: known.answer, headers: { "x-dosya-upload": "one-shot", "x-dosya-idempotent-replay": "true" } };
    if (known) return door(409, { ok: false, error: "An upload with this idempotency key is in progress" }, { "retry-after": "5" });
    const file = { id: `file_${this.files.length + 1}`, name: q.get("file_name")!, size: put.size };
    this.files.push(file);
    const body = { ok: true, file: { id: file.id, name: file.name, size_bytes: file.size, version: 1 } };
    this.keys.set(key, { what, answer: JSON.stringify(body) });
    if (this.loseAnswer > 0) { this.loseAnswer -= 1; throw new Error("unexpected end of stream on https://api.dosya.dev/..."); }
    return door(201, body);
  };
  /** Claim a key without ever finishing: a first try that is still running. */
  hold(key: string, put: { workspace: string; folder: string; name: string; size: number }): void {
    this.keys.set(key, { what: JSON.stringify([put.workspace, put.folder, put.name, put.size]) });
  }
}

/** What the queue does with an item: it keeps the key it is handed and sends the item as it stands. */
function queued(over: Partial<UploadItem> = {}) {
  const row = { ...item, ...over };
  const keys: UploadKey[] = [];
  const progress: number[] = [];
  const send = (opts: Partial<NonNullable<Parameters<typeof uploadOne>[3]>> = {}) =>
    uploadOne({ ...row }, row.workspaceId, (p) => progress.push(p), {
      onKey: (k) => { keys.push(k); row.uploadKey = k; },
      ...opts,
    });
  return { row, keys, progress, send };
}

/** Wait for what happens in its own time, which can take a while on a busy machine. */
const until = async (done: () => boolean) => {
  for (const end = Date.now() + 4000; !done() && Date.now() < end;) await new Promise((r) => setTimeout(r, 2));
};
const failure = (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error("should have failed"); }, (e) => e);
const inits = () => mockApiRequest.mock.calls.filter((c) => c[0] === "/api/upload/init").map((c) => c[1].body);

let server: Door;
beforeEach(() => {
  jest.clearAllMocks();
  mockMem.clear();
  mockDisk.clear();
  mockUnreadable.clear();
  mockText.clear();
  mockPuts.length = 0;
  mockAuth.token = "tok_1";
  mockAuth.refresh.mockReset();
  mockNetwork.mockReset().mockResolvedValue({ type: "WIFI", isConnected: true });
  __resetDirectCapability();
  mockDisk.set(PICKED, { size: 100, modificationTime: 1_710_000_000.5 });
  server = new Door();
  mockServe = (put) => (put.url.pathname === "/api/upload/file" ? server.serve(put) : { status: 201, body: JSON.stringify({ ok: true, file: { id: "file_two_steps", size_bytes: put.size } }) });
  mockApiRequest.mockImplementation(async () => ({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" }));
  useMaintenanceStore.setState({ maintenance: null });
});

describe("which way a file goes", () => {
  it.each([[0], [1], [8 * MB]])("sends %i bytes in one request and never asks init", async (size) => {
    mockDisk.set(PICKED, { size });
    await expect(queued({ size }).send()).resolves.toEqual({ fileId: "file_1", sizeBytes: size, version: 1 });
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/file"]);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it("asks init first for one byte more, as before", async () => {
    mockDisk.set(PICKED, { size: 8 * MB + 1 });
    await expect(queued({ size: 8 * MB + 1 }).send()).resolves.toEqual({ fileId: "file_two_steps", sizeBytes: 8 * MB + 1 });
    expect(inits()).toEqual([expect.objectContaining({ file_size: 8 * MB + 1 })]);
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/s1"]);
  });

  it("measures a file whose size the picker did not know", async () => {
    mockDisk.set(PICKED, { size: 20 * MB });
    await queued({ size: 0 }).send();
    expect(inits()).toEqual([expect.objectContaining({ file_size: 20 * MB })]);

    mockDisk.set(PICKED, { size: 3 * MB });
    mockPuts.length = 0;
    await queued({ size: 0 }).send();
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/file"]);
  });

  it("goes by the file on the disk when the picker's size is wrong", async () => {
    mockDisk.set(PICKED, { size: 9 * MB });
    await queued({ size: 100 }).send();
    expect(inits()).toEqual([expect.objectContaining({ file_size: 9 * MB })]);

    mockDisk.set(PICKED, { size: 100 });
    mockPuts.length = 0;
    await queued({ size: 9 * MB }).send();
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/file"]);
  });

  it("looks up a missing size outside our own storage too, but does not believe that the file is gone", async () => {
    const outside = "file:///var/mobile/Media/DCIM/clip.mov";
    mockDisk.set(outside, { size: 20 * MB });
    await queued({ uri: outside, size: 0 }).send();
    expect(inits()).toEqual([expect.objectContaining({ file_size: 20 * MB })]);
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/s1"]);

    mockDisk.delete(outside);
    mockPuts.length = 0;
    await queued({ uri: outside, size: 0 }).send();
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/file"]);
  });

  // A size nobody can tell up front: the system still sends the real length, so
  // the server is the one to say that the file is too large for this way.
  it("falls back once, with the real size, when the file turns out to be too large", async () => {
    const outside = "file:///var/mobile/Media/DCIM/big.mov";
    mockDisk.set(outside, { size: 70 * MB });
    (FS.getInfoAsync as jest.Mock).mockRejectedValueOnce(new Error("no access"));
    mockServe = (put) => (put.url.pathname === "/api/upload/file"
      ? door(413, { ok: false, error: "Files over 50 MB use /api/upload/init and the resumable upload", code: "upload_one_shot_too_large" })
      : { status: 201, body: JSON.stringify({ ok: true, file: { id: "f" } }) });
    mockApiRequest.mockResolvedValue({
      ok: true, session_id: "s1", upload_url: "/api/upload/s1",
      resumable: { part_size: 10 * MB, total_parts: 7, part_upload_url: "/p", complete_url: "/c", status_url: "/s" },
    });

    await expect(queued({ uri: outside, size: 0 }).send()).resolves.toEqual({ fileId: "file_big", sizeBytes: null });

    expect(mockPuts).toHaveLength(1);
    expect(inits()).toEqual([expect.objectContaining({ file_size: 70 * MB })]);
    // The parts are cut by the real size too, not by the one the picker gave.
    expect((uploadResumable as jest.Mock).mock.calls[0][0]).toMatchObject({ size: 70 * MB });
  });

  it("asks init first when it is told to, also for a small file", async () => {
    await expect(queued().send({ askFirst: true })).resolves.toMatchObject({ fileId: "file_two_steps" });
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/s1"]);
  });

  it("sends nothing at all for a file that is gone from the phone", async () => {
    mockDisk.delete(PICKED);
    const e = await failure(queued().send());
    expect(e.message).toMatch(/Source file is missing/);
    expect(mockPuts).toHaveLength(0);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });
});

describe("what goes out", () => {
  it.each([
    ["a&b=c+d#e%20f?.txt"],
    ["100% / it's \"done\" (1).pdf"],
    ["\u{1F3D6}️ été é 日本.jpg"],
  ])("carries the name %s exactly", async (name) => {
    await queued({ name }).send();
    const q = mockPuts[0].url.searchParams;
    expect(q.get("file_name")).toBe(name);
    expect(q.get("workspace_id")).toBe("w1");
    expect(q.get("folder_id")).toBe("fold1");
    expect([...q.keys()].sort()).toEqual(["file_name", "folder_id", "workspace_id"]);
  });

  it("leaves out what it does not have, and names the file a new version is for", async () => {
    await queued({ folderId: null }).send();
    expect([...mockPuts[0].url.searchParams.keys()].sort()).toEqual(["file_name", "workspace_id"]);
    await queued({ folderId: null, versionOfFileId: "file_7" }).send();
    expect(mockPuts[1].url.searchParams.get("file_id")).toBe("file_7");
    expect(mockPuts[1].url.searchParams.has("expected_version")).toBe(false);
    await queued({ versionOfFileId: "file_7", expectedVersion: 3 }).send();
    expect(mockPuts[2].url.searchParams.get("expected_version")).toBe("3");
    await queued({ name: "cut \ud83c.txt", versionOfFileId: "file_7", expectedVersion: 3 }).send();
    expect(inits()).toEqual([expect.objectContaining({ file_id: "file_7", expected_version: 3 })]);
  });

  // Half of a surrogate pair can not be written into a URL. JSON can carry it.
  it("asks init for a name that has no place in a URL", async () => {
    await expect(queued({ name: "cut \ud83c.txt" }).send()).resolves.toMatchObject({ fileId: "file_two_steps" });
    expect(inits()).toEqual([expect.objectContaining({ file_name: "cut \ud83c.txt" })]);
  });

  it("sends the headers of a PUT, those every request carries, and a key", async () => {
    const device = await ensureDeviceId();
    await queued({ sourceCreatedAt: 1_700_000_000, sourceModifiedAt: 1_700_000_100 }).send();
    expect(mockPuts[0].headers).toMatchObject({
      Authorization: "Bearer tok_1",
      "Content-Type": "image/jpeg",
      "X-Dosya-Source-Ctime": "1700000000",
      "X-Dosya-Source-Mtime": "1700000100",
      [DEVICE_ID_HEADER]: device,
    });
    expect(mockPuts[0].headers[KEY]).toMatch(UUID_V4);
  });

  it("keeps the database bookmark of the answer for the next request", async () => {
    mockServe = () => door(201, { ok: true, file: { id: "f" } }, { "x-d1-bookmark": "bm_after_upload" });
    await queued().send();
    expect(contextHeaders()["X-D1-Bookmark"]).toBe("bm_after_upload");
    await queued().send();
    expect(mockPuts[1].headers["X-D1-Bookmark"]).toBe("bm_after_upload");
  });

  it("reports the progress of the one request", async () => {
    const q = queued();
    await q.send();
    expect(q.progress).toEqual([0.5, 1]);
  });
});

describe("a repeat stores the file once", () => {
  it("is answered with the stored file when only the answer was lost", async () => {
    const q = queued();
    server.loseAnswer = 1;
    const e = await failure(q.send());
    expect(classifyUploadError(e.message, e)).toBe("transient");

    await expect(q.send()).resolves.toEqual({ fileId: "file_1", sizeBytes: 100, version: 1 });
    expect(mockPuts[1].headers[KEY]).toBe(mockPuts[0].headers[KEY]);
    expect(server.files).toHaveLength(1);
  });

  it("uses a new key for every upload, also for two new versions of one file", async () => {
    // The contact card editor sends a fresh item per save, under one id.
    await uploadOne({ ...item, versionOfFileId: "file_7" }, "w1", () => {});
    await uploadOne({ ...item, versionOfFileId: "file_7" }, "w1", () => {});
    expect(mockPuts[1].headers[KEY]).not.toBe(mockPuts[0].headers[KEY]);
    expect(server.files).toHaveLength(2);
  });

  it.each<[string, () => Partial<UploadItem> | void]>([
    ["its content changed", () => { mockDisk.set(PICKED, { size: 100, modificationTime: 1_710_000_999 }); }],
    ["its size changed", () => { mockDisk.set(PICKED, { size: 101, modificationTime: 1_710_000_000.5 }); }],
    ["it is now for a new version", () => ({ versionOfFileId: "file_7" })],
    ["it goes to another folder", () => ({ folderId: "fold2" })],
  ])("takes a new key when %s", async (_what, change) => {
    const q = queued();
    server.loseAnswer = 1;
    await failure(q.send());
    Object.assign(q.row, change() ?? {});
    await q.send();
    expect(mockPuts[1].headers[KEY]).not.toBe(mockPuts[0].headers[KEY]);
    expect(server.files).toHaveLength(2);
  });

  it("sends the key the item already has, which may never have been used", async () => {
    const q = queued({ uploadKey: { key: "11111111-1111-4111-8111-111111111111" } });
    await q.send();
    expect(mockPuts[0].headers[KEY]).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("keeps the key through a refreshed sign-in", async () => {
    mockAuth.refresh.mockImplementation(async () => { mockAuth.token = "tok_2"; return "refreshed"; });
    const serve = mockServe;
    mockServe = (put) => (put.headers.Authorization === "Bearer tok_1" ? { status: 401, body: JSON.stringify({ ok: false, error: "Invalid or expired token" }) } : serve(put));

    await expect(queued().send()).resolves.toMatchObject({ fileId: "file_1" });

    expect(mockPuts.map((p) => p.headers.Authorization)).toEqual(["Bearer tok_1", "Bearer tok_2"]);
    expect(mockPuts[1].headers[KEY]).toBe(mockPuts[0].headers[KEY]);
    expect(mockAuth.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh again when another upload has already done it", async () => {
    const serve = mockServe;
    mockServe = (put) => {
      if (put.headers.Authorization !== "Bearer tok_1") return serve(put);
      mockAuth.token = "tok_2"; // renewed while this one was on its way
      return { status: 401, body: JSON.stringify({ ok: false, error: "Invalid or expired token" }) };
    };
    await expect(queued().send()).resolves.toMatchObject({ fileId: "file_1" });
    expect(mockAuth.refresh).not.toHaveBeenCalled();
  });

  it("keeps the key when the file has to be copied before it can be read", async () => {
    const outside = "file:///var/mobile/Media/DCIM/a.jpg";
    mockDisk.set(outside, { size: 100 });
    mockUnreadable.add(outside);
    const q = queued({ uri: outside });
    await expect(q.send()).resolves.toMatchObject({ fileId: "file_1" });
    expect(q.keys).toHaveLength(1);
    expect(mockPuts.map((p) => p.src)).toEqual(["file:///cache/upload-up_1"]);
    // The device is remembered as one that needs the copy, and the copy goes.
    expect(mockMem.get("dosya.upload.directCapability")).toBe("copy");
    expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/upload-up_1", { idempotent: true });
  });
});

// The real queue, controller and runner; only the network and the disk are not.
describe("an app that is closed before the answer is in", () => {
  const status = () => useUploadStore.getState().items[0]?.status;
  const relaunch = async () => {
    useUploadStore.setState({ items: [] });
    await new Promise((r) => setTimeout(r, 0));
    __resetUploadQueuePersistence();
    await hydrateUploadQueue();
  };
  /** The server stores the file, but the phone does not live to hear of it. */
  const storeInSilence = () => {
    const serve = mockServe;
    mockServe = (put) => { void serve(put); mockServe = serve; return new Promise<Answer>(() => {}); };
  };
  beforeEach(() => { useUploadStore.setState({ items: [] }); __resetUploadQueuePersistence(); });

  it("does not store the file again when somebody taps Retry on the interrupted row", async () => {
    storeInSilence();
    useUploadStore.getState().enqueue([{ ...item, status: "queued" }]);
    startUploads();
    await until(() => server.files.length === 1);
    await persistUploadQueue();

    await relaunch();
    expect(useUploadStore.getState().items).toEqual([expect.objectContaining({ status: "error", error: "Interrupted - tap to retry" })]);
    retryItem("up_1");
    await until(() => status() === "done");

    expect(useUploadStore.getState().items[0]).toMatchObject({ status: "done", fileId: "file_1" });
    expect(mockPuts).toHaveLength(2);
    expect(server.files).toHaveLength(1);
  });

  // The queue is written half a second after it changes, so what is on the disk
  // can be older than the first try.
  it("does not store the file again when the disk still says that it was never sent", async () => {
    storeInSilence();
    useUploadStore.getState().enqueue([{ ...item, status: "queued" }]);
    await persistUploadQueue();
    startUploads();
    await until(() => server.files.length === 1);

    await relaunch();
    expect(status()).toBe("queued");
    resumeUploadQueue();
    await until(() => status() === "done");

    expect(useUploadStore.getState().items[0]).toMatchObject({ status: "done", fileId: "file_1" });
    expect(mockPuts).toHaveLength(2);
    expect(server.files).toHaveLength(1);
  });
});

describe("while the first try is still running", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const held = { key: "22222222-2222-4222-8222-222222222222" };
  const hold = () => server.hold(held.key, { workspace: "w1", folder: "fold1", name: "p.jpg", size: 100 });

  it("waits as told and asks again with the same key", async () => {
    hold();
    const sent = queued({ uploadKey: held }).send();
    await jest.advanceTimersByTimeAsync(4_900);
    expect(mockPuts).toHaveLength(1);
    // The first try ends in the meantime: its file is what the repeat hears of.
    server.serve = () => ({ status: 200, body: JSON.stringify({ ok: true, file: { id: "file_first", size_bytes: 100 } }), headers: { "x-dosya-upload": "one-shot", "x-dosya-idempotent-replay": "true" } });
    await jest.advanceTimersByTimeAsync(200);
    await expect(sent).resolves.toEqual({ fileId: "file_first", sizeBytes: 100 });
    expect(mockPuts.map((p) => p.headers[KEY])).toEqual([held.key, held.key]);
  });

  it("takes a new key after two repeats", async () => {
    hold();
    const q = queued({ uploadKey: held });
    const sent = q.send();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(mockPuts).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(sent).resolves.toMatchObject({ fileId: "file_1" });
    const keys = mockPuts.map((p) => p.headers[KEY]);
    expect(keys.slice(0, 3)).toEqual([held.key, held.key, held.key]);
    expect(keys).toHaveLength(4);
    expect(keys[3]).toMatch(UUID_V4);
    expect(keys[3]).not.toBe(held.key);
    // The queue knows the key that is in use now.
    expect(q.row.uploadKey?.key).toBe(keys[3]);
  });

  it("gives up after one new key instead of going round for ever", async () => {
    mockServe = () => door(409, { ok: false, error: "An upload with this idempotency key is in progress" }, { "retry-after": "5" });
    const e = failure(queued().send());
    await jest.advanceTimersByTimeAsync(60_000);
    expect(await e).toMatchObject({ status: 409 });
    expect(mockPuts).toHaveLength(6);
  });

  it("stops waiting when the upload is cancelled", async () => {
    hold();
    const abort = new AbortController();
    const e = failure(queued({ uploadKey: held }).send({ signal: abort.signal }));
    await jest.advanceTimersByTimeAsync(1_000);
    abort.abort();
    expect(await e).toMatchObject({ name: "UploadCancelledError" });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockPuts).toHaveLength(1);
  });
});

describe("refusals", () => {
  it("takes a new key at once when the old one was used for another file", async () => {
    const used = { key: "33333333-3333-4333-8333-333333333333" };
    server.hold(used.key, { workspace: "w1", folder: "fold1", name: "other.jpg", size: 1 });
    await expect(queued({ uploadKey: used }).send()).resolves.toMatchObject({ fileId: "file_1" });
    expect(mockPuts).toHaveLength(2);
    expect(mockPuts[1].headers[KEY]).not.toBe(used.key);
  });

  it.each([
    [400, { ok: false, error: "This file type is not allowed in this workspace" }],
    [403, { ok: false, error: "You don't have access to the upload page" }],
    [404, { ok: false, error: "Destination folder not found" }],
    [409, { ok: false, error: "version_conflict", current_version: 4 }],
    [409, { ok: false, error: "A file with this name already exists in this folder", code: "name_conflict" }],
    [413, { ok: false, error: "This role does not permit files larger than 5 bytes (max_file_size_bytes)" }],
  ])("is final on a %i: same sentence and code as init gives, and no second way (%j)", async (status, body) => {
    mockServe = () => door(status, body);
    const q = queued();
    const e = await failure(q.send());
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ message: body.error, status, code: (body as { code?: string }).code, data: body });
    expect(mockPuts).toHaveLength(1);
    expect(mockApiRequest).not.toHaveBeenCalled();
    // Refused means not stored: the next try is a new upload.
    expect(q.row.uploadKey?.key).toMatch(UUID_V4);
    expect(q.row.uploadKey?.key).not.toBe(mockPuts[0].headers[KEY]);
  });

  // Turned away before it reached the door: that says nothing about an earlier
  // try, whose file may be stored under this key.
  it("keeps the key when the request was turned away before the door", async () => {
    mockServe = () => ({ status: 429, body: JSON.stringify({ ok: false, error: "Too many requests" }), headers: { "retry-after": "20" } });
    const q = queued();
    const e = await failure(q.send());
    expect(e).toMatchObject({ status: 429, message: "Too many requests", retryAfterS: 20 });
    expect(q.row.uploadKey?.key).toBe(mockPuts[0].headers[KEY]);
  });

  it("reads a full workspace and full upload slots the way the queue knows them", async () => {
    mockServe = () => door(400, { ok: false, error: "Storage limit reached (5 GB of 5 GB used). Upgrade to get more space.", code: "quota_exceeded" });
    const full = await failure(queued().send());
    expect(classifyUploadError(full.message, full)).toBe("fatal");
    mockServe = () => door(400, { ok: false, error: "You have 5 uploads in progress. Wait for them to finish before starting more.", error_code: "concurrent_upload_limit", max_concurrent_uploads: 5 });
    const busy = await failure(queued().send());
    expect(classifyUploadError(busy.message, busy)).toBe("cap");
  });

  it.each([
    ["a server that does not know this way", { status: 404, body: JSON.stringify({ ok: false, error: "Not found" }), headers: {} }],
    ["a page instead of an answer", { status: 404, body: "<!doctype html><title>404</title>", headers: { "content-type": "text/html" } }],
    ["a server that takes no PUT there", { status: 405, body: "", headers: {} }],
    ["a gate before the server that takes no body of this size", { status: 413, body: "<html>413 Request Entity Too Large</html>", headers: {} }],
  ])("uses init and a PUT after %s, once", async (_what, answer) => {
    const serve = mockServe;
    mockServe = (put) => (put.url.pathname === "/api/upload/file" ? answer : serve(put));
    await expect(queued().send()).resolves.toMatchObject({ fileId: "file_two_steps" });
    expect(mockPuts.map((p) => p.url.pathname)).toEqual(["/api/upload/file", "/api/upload/s1"]);
    expect(inits()).toHaveLength(1);
  });

  it("is final when the sign-in is over, after one refresh", async () => {
    mockAuth.refresh.mockResolvedValue("rejected");
    mockServe = () => ({ status: 401, body: JSON.stringify({ ok: false, error: "Invalid or expired token" }) });
    const e = await failure(queued().send());
    expect(e).toMatchObject({ status: 401, message: "Invalid or expired token" });
    expect(mockPuts).toHaveLength(1);

    mockAuth.refresh.mockImplementation(async () => { mockAuth.token = "tok_2"; return "refreshed"; });
    mockPuts.length = 0;
    await failure(queued().send());
    expect(mockPuts).toHaveLength(2);
  });

  // The 401 proves nothing when the refresh could not reach the server.
  it("tries again later when the sign-in could not be refreshed", async () => {
    mockAuth.refresh.mockResolvedValue("unavailable");
    mockServe = () => ({ status: 401, body: JSON.stringify({ ok: false, error: "Invalid or expired token" }) });
    const q = queued();
    const e = await failure(q.send());
    expect(classifyUploadError(e.message, e)).toBe("transient");
    expect(q.row.uploadKey?.key).toBe(mockPuts[0].headers[KEY]);
  });

  it("shows the maintenance screen when uploads from the phone are switched off", async () => {
    mockServe = () => ({ status: 503, body: JSON.stringify({ ok: false, code: "surface_disabled", surface: "mobile", message: "brb" }) });
    const e = await failure(queued().send());
    expect(e).toMatchObject({ status: 503, code: "surface_disabled" });
    expect(classifyUploadError(e.message, e)).toBe("hard");
    expect(useMaintenanceStore.getState().maintenance).toEqual({ surface: "mobile", message: "brb" });
  });
});

describe("when nobody knows whether the file arrived", () => {
  it.each<[string, () => Answer]>([
    ["the server failed", () => door(500, { ok: false, error: "Could not start the upload" })],
    ["a gateway answered for it", () => ({ status: 502, body: "<html>bad gateway</html>" })],
    ["the phone is offline", () => { throw new Error("Unable to resolve host \"api.dosya.dev\": No address associated with hostname"); }],
    ["the line broke", () => { throw new Error("unexpected end of stream on https://api.dosya.dev/..."); }],
    ["the system gave no reason", () => { throw new Error(); }],
  ])("is tried again with the same key after %s", async (_what, answer) => {
    mockServe = answer;
    const q = queued();
    const e = await failure(q.send());
    expect(classifyUploadError(e.message, e)).toBe("transient");
    expect(q.row.uploadKey?.key).toBe(mockPuts[0].headers[KEY]);
    expect(mockPuts).toHaveLength(1);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it("says that the connection failed, not what the system calls it", async () => {
    mockServe = () => { throw new Error("Error Domain=NSURLErrorDomain Code=-1009 \"offline\" NSErrorFailingURLStringKey=https://api.dosya.dev/api/upload/file?file_name=p.jpg"); };
    const e = await failure(queued().send());
    expect(e.message).toBe("Network request failed");
  });

  // A hotel's sign-in page answers every request with 200 and its own HTML.
  it.each([
    ["a page", { status: 200, body: "<html>Welcome to our Wi-Fi</html>" }],
    ["an empty answer", { status: 201, body: "" }],
    ["an answer without a file", { status: 200, body: JSON.stringify({ ok: true }) }],
  ])("does not take %s for a stored file", async (_what, answer) => {
    mockServe = () => answer;
    const q = queued();
    const e = await failure(q.send());
    expect(e.message).toBe("Malformed server response");
    expect(q.row.uploadKey?.key).toBe(mockPuts[0].headers[KEY]);
  });
});

// iOS lets an upload task wait for a connection, for days if need be. init used
// to be the first thing asked, and fails at once.
describe("a phone without a connection", () => {
  const offline = () => {
    mockNetwork.mockResolvedValue({ type: "NONE", isConnected: false });
    mockApiRequest.mockRejectedValue(new ApiError("Network request failed", 0));
  };

  it("says so at once instead of waiting for one", async () => {
    offline();
    mockServe = () => new Promise<Answer>(() => {});
    const e = await failure(queued().send());
    expect(e.message).toBe("Network request failed");
    expect(classifyUploadError(e.message, e)).toBe("transient");
    expect(mockPuts).toHaveLength(0);
  });

  it("keeps the key of a file that may have arrived before the connection went", async () => {
    const q = queued();
    server.loseAnswer = 1;
    await failure(q.send());
    offline();
    await failure(q.send());
    mockNetwork.mockResolvedValue({ type: "WIFI", isConnected: true });
    await expect(q.send()).resolves.toEqual({ fileId: "file_1", sizeBytes: 100, version: 1 });
    expect(mockPuts).toHaveLength(2);
    expect(server.files).toHaveLength(1);
  });

  it.each([
    ["is wrong about it", async () => ({ type: "UNKNOWN", isConnected: false })],
    ["can not tell", async () => { throw new Error("no such module"); }],
  ])("sends the file all the same when it %s", async (_what, state) => {
    mockNetwork.mockImplementation(state);
    await expect(queued().send()).resolves.toEqual({ fileId: "file_1", sizeBytes: 100, version: 1 });
    expect(inits()).toEqual([]);
  });
});

describe("a file the phone can not read", () => {
  it("is not taken for a lost connection, and the error does not repeat the file's name from the URL", async () => {
    const outside = "file:///storage/emulated/0/DCIM/a.jpg";
    mockDisk.set(outside, { size: 100 });
    mockServe = (put) => { throw new Error(`/storage/a.jpg: open failed: EACCES (Permission denied) ${put.url.href}`); };
    const e = await failure(queued({ uri: outside, name: "timeout.jpg" }).send());
    expect(e.message).toMatch(/open failed/);
    expect(e.message).toContain("https://api.dosya.dev/api/upload/file");
    expect(e.message).not.toMatch(/timeout\.jpg/);
    expect(classifyUploadError(e.message, e)).toBe("hard");
  });
});

describe("cancelling", () => {
  it("stops the request on its way and starts nothing else", async () => {
    mockServe = () => new Promise<Answer>(() => {});
    const abort = new AbortController();
    const e = failure(queued().send({ signal: abort.signal }));
    await until(() => mockPuts.length === 1);
    abort.abort();
    expect(await e).toMatchObject({ name: "UploadCancelledError" });
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockPuts).toHaveLength(1);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it("sends nothing when it was cancelled before the first byte", async () => {
    const abort = new AbortController();
    abort.abort();
    expect(await failure(queued().send({ signal: abort.signal }))).toMatchObject({ name: "UploadCancelledError" });
    expect(mockPuts).toHaveLength(0);
  });

  // init took an upload slot for it, which would otherwise stay taken for minutes.
  it("stops the PUT of a larger file as well, and gives its session back", async () => {
    mockDisk.set(PICKED, { size: 9 * MB });
    mockServe = () => new Promise<Answer>(() => {});
    const abort = new AbortController();
    const e = failure(queued({ size: 9 * MB }).send({ signal: abort.signal }));
    await until(() => mockPuts.length === 1);
    abort.abort();
    expect(await e).toMatchObject({ name: "UploadCancelledError" });
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/upload/s1", { method: "DELETE" });
  });

  it("gives the session back when it was cancelled while init was asked", async () => {
    mockDisk.set(PICKED, { size: 9 * MB });
    const abort = new AbortController();
    mockApiRequest.mockImplementation(async (path: string) => {
      if (path !== "/api/upload/init") throw new Error("Network request failed"); // nobody is told
      abort.abort();
      return { ok: true, session_id: "s1", upload_url: "/api/upload/s1" };
    });
    expect(await failure(queued({ size: 9 * MB }).send({ signal: abort.signal }))).toMatchObject({ name: "UploadCancelledError" });
    expect(mockPuts).toHaveLength(0);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/upload/s1", { method: "DELETE" });
  });

  it("keeps the session of an upload that only failed", async () => {
    mockDisk.set(PICKED, { size: 9 * MB });
    mockServe = () => { throw new Error("unexpected end of stream"); };
    await failure(queued({ size: 9 * MB }).send());
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
  });
});
