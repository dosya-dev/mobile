const mockMem = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => (mockMem.has(k) ? mockMem.get(k)! : null)),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockMem.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockMem.delete(k); }),
}));
import { uploadOne, sweepUploadCache, __resetDirectCapability } from "./runner";
import type { UploadItem } from "./types";
import { ApiError } from "@/api/errors";
import { UploadCancelledError } from "./cancel";
import { NoAnswerError, UploadHttpError } from "./uploadError";

jest.mock("@/api", () => ({ apiRequest: jest.fn(), API_BASE_URL: "https://api.dosya.dev" }));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "dosm_tok" }));
const mockUploadResumable = jest.fn();
jest.mock("./resumable", () => ({ uploadResumable: (...a: unknown[]) => mockUploadResumable(...a) }));
const mockUploadAsync = jest.fn();
jest.mock("expo-file-system/legacy", () => ({
  FileSystemUploadType: { BINARY_CONTENT: "BINARY_CONTENT" },
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  copyAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  readDirectoryAsync: jest.fn(async () => [] as string[]),
  // The source is stat'ed right before every native upload attempt (see
  // runner.ts); default to "present" so the existing cases are unchanged.
  getInfoAsync: jest.fn(async () => ({ exists: true })),
  createUploadTask: jest.fn((_url: string, _uri: string, _opts: any, _cb: any) => ({ uploadAsync: mockUploadAsync })),
}));

import { apiRequest } from "@/api";
import * as FS from "expo-file-system/legacy";

// Too large for one request: these are the cases of init and a PUT. The small
// ones are in oneRequest.test.ts.
const item: UploadItem = { id: "u1", name: "p.jpg", uri: "file://p", size: 9 * 1024 * 1024, mime: "image/jpeg", folderId: "fold1", workspaceId: "w1", status: "queued", progress: 0 };

describe("uploadOne", () => {
  beforeEach(() => {
    mockMem.clear();
    __resetDirectCapability();
  });
  afterEach(() => jest.clearAllMocks());

  it("tries an out-of-sandbox source DIRECTLY first and remembers the device can (no copy)", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockResolvedValue({ status: 200, body: JSON.stringify({ ok: true, file: { id: "file_123" } }) });
    const id = await uploadOne(item, "w1", () => {});
    expect(FS.copyAsync).not.toHaveBeenCalled();
    expect(FS.createUploadTask).toHaveBeenCalledWith(
      "https://api.dosya.dev/api/upload/s1", "file://p",
      expect.objectContaining({ httpMethod: "PUT", headers: expect.objectContaining({ Authorization: "Bearer dosm_tok", "Content-Type": "image/jpeg" }) }),
      expect.any(Function),
    );
    expect(mockMem.get("dosya.upload.directCapability")).toBe("direct");
    expect(id).toEqual({ fileId: "file_123", sizeBytes: null });
  });

  /**
   * expo's createUploadTask has no exists check and runs on a background
   * NSURLSession, which throws an uncatchable NSInvalidArgumentException when
   * the source cannot be opened - that aborted a whole overnight backup at
   * 01:47 after a staged copy had been swept. The stat turns it into this
   * item's error.
   */
  it("fails the item, not the process, when an in-sandbox source has vanished", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    (FS.getInfoAsync as jest.Mock).mockResolvedValueOnce({ exists: false });
    const staged = { ...item, uri: "file:///cache/upload-staged-u1" };
    await expect(uploadOne(staged, "w1", () => {})).rejects.toThrow(/Source file is missing/);
    expect(FS.createUploadTask).not.toHaveBeenCalled();
    expect(apiRequest).not.toHaveBeenCalled();
    // Not a read failure of the device: it must not flip into copy mode.
    expect(mockMem.get("dosya.upload.directCapability")).toBeUndefined();
  });

  it("notices a source that goes while the server is asked", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    (FS.getInfoAsync as jest.Mock).mockResolvedValueOnce({ exists: true }).mockResolvedValueOnce({ exists: false });
    await expect(uploadOne({ ...item, uri: "file:///cache/upload-staged-u1" }, "w1", () => {})).rejects.toThrow(/Source file is missing/);
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(FS.createUploadTask).not.toHaveBeenCalled();
  });

  it("does not stat a Photos-library source - the direct read decides that", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockResolvedValue({ status: 200, body: JSON.stringify({ ok: true, file: { id: "file_123" } }) });
    await uploadOne(item, "w1", () => {});
    expect(FS.getInfoAsync).not.toHaveBeenCalled();
    expect(FS.createUploadTask).toHaveBeenCalledTimes(1);
  });

  it("falls back to copy+retry on a read failure and remembers the device needs copies", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync
      .mockRejectedValueOnce(new Error("The file couldn’t be opened. NSURLErrorDomain error -1."))
      .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ ok: true, file: { id: "file_123" } }) });
    const id = await uploadOne(item, "w1", () => {});
    expect(FS.copyAsync).toHaveBeenCalledWith({ from: "file://p", to: "file:///cache/upload-u1" });
    expect(FS.createUploadTask).toHaveBeenLastCalledWith(
      "https://api.dosya.dev/api/upload/s1", "file:///cache/upload-u1", expect.anything(), expect.any(Function),
    );
    expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/upload-u1", { idempotent: true });
    expect(mockMem.get("dosya.upload.directCapability")).toBe("copy");
    expect(id).toEqual({ fileId: "file_123", sizeBytes: null });
  });

  it("copies up-front once the device is known to need copies", async () => {
    mockMem.set("dosya.upload.directCapability", "copy");
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockResolvedValue({ status: 200, body: JSON.stringify({ ok: true, file: { id: "file_123" } }) });
    await uploadOne(item, "w1", () => {});
    expect(FS.copyAsync).toHaveBeenCalledTimes(1);
    expect(mockUploadAsync).toHaveBeenCalledTimes(1); // no failed direct attempt
  });

  it("does NOT flip to copy mode on a network failure (rethrows)", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockRejectedValue(new Error("NSURLErrorDomain error -1009: offline"));
    await expect(uploadOne(item, "w1", () => {})).rejects.toThrow(/-1009/);
    expect(FS.copyAsync).not.toHaveBeenCalled();
    expect(mockMem.has("dosya.upload.directCapability")).toBe(false);
  });

  it("skips the copy when the source is already in the sandbox cache", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockResolvedValue({ status: 200, body: JSON.stringify({ ok: true, file: { id: "f2" } }) });
    await uploadOne({ ...item, uri: "file:///cache/ImagePicker/x.jpg" }, "w1", () => {});
    expect(FS.copyAsync).not.toHaveBeenCalled();
    expect(FS.createUploadTask).toHaveBeenCalledWith(
      "https://api.dosya.dev/api/upload/s1", "file:///cache/ImagePicker/x.jpg", expect.anything(), expect.any(Function),
    );
  });

  // A file over the server's multipart threshold used to throw "Large files
  // (over 50 MB) aren't supported for mobile upload yet." - the manual queue
  // only ever spoke single PUT, while the photo backup path had a complete
  // resumable uploader sitting next to it.
  describe("a large (resumable) file", () => {
    const big2 = (session: unknown) => ({ ...big, resumableSession: session });
    const big: UploadItem = { ...item, name: "clip.mp4", size: 122 * 1024 * 1024, mime: "video/mp4" };
    const resumableInit = {
      ok: true,
      session_id: "s1",
      upload_url: "/api/upload/s1",
      resumable: {
        part_size: 10 * 1024 * 1024,
        total_parts: 13,
        part_upload_url: "/api/upload/s1/part",
        complete_url: "/api/upload/s1/complete",
        status_url: "/api/upload/s1/status",
      },
    };

    it("uploads it in parts instead of refusing", async () => {
      (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
      mockUploadResumable.mockResolvedValue("file_big");

      await expect(uploadOne(big, "w1", () => {})).resolves.toEqual({ fileId: "file_big", sizeBytes: null });
      expect(mockUploadResumable).toHaveBeenCalledTimes(1);
    });

    // The trap: uploadResumable inits its OWN session when it is not handed
    // one. Calling it bare here would orphan the session this function just
    // created - and each session holds a workspace concurrency slot until the
    // server reclaims it 15 minutes later, so a couple of retries could lock
    // the user out of every transfer.
    it("hands over the session it already opened rather than opening a second one", async () => {
      (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
      mockUploadResumable.mockResolvedValue("file_big");

      await uploadOne(big, "w1", () => {});

      const inits = (apiRequest as jest.Mock).mock.calls.filter((c) => c[0] === "/api/upload/init");
      expect(inits).toHaveLength(1);
      expect(mockUploadResumable).toHaveBeenCalledWith(
        big,
        "w1",
        expect.any(Function),
        {
          savedSession: {
            sessionId: "s1",
            fileSize: 122 * 1024 * 1024,
            partSize: 10 * 1024 * 1024,
            partUploadUrl: "/api/upload/s1/part",
            completeUrl: "/api/upload/s1/complete",
            statusUrl: "/api/upload/s1/status",
          },
        },
      );
    });

    it("passes on that the server is ready for parts in any order", async () => {
      (apiRequest as jest.Mock).mockResolvedValue({ ...resumableInit, resumable: { ...resumableInit.resumable, parallel_parts: true } });
      mockUploadResumable.mockResolvedValue("file_big");
      const onSession = jest.fn();
      await uploadOne(big, "w1", () => {}, { onSession });
      expect(onSession).toHaveBeenCalledWith(expect.objectContaining({ parallelParts: true }));
      expect(mockUploadResumable.mock.calls[0][3].savedSession).toMatchObject({ sessionId: "s1", parallelParts: true });
    });

    it("lets a cancel reach the parts, of a new session and of a stored one", async () => {
      (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
      mockUploadResumable.mockResolvedValue("file_big");
      const { signal } = new AbortController();
      await uploadOne(big, "w1", () => {}, { signal });
      const { savedSession } = mockUploadResumable.mock.calls[0][3];
      await uploadOne({ ...big, resumableSession: savedSession }, "w1", () => {}, { signal });
      expect(mockUploadResumable.mock.calls.map((c) => c[3].signal === signal)).toEqual([true, true]);
    });

    it("reports part progress to the caller", async () => {
      (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
      mockUploadResumable.mockImplementation(async (_i: unknown, _w: unknown, onProgress: (p: number) => void) => {
        onProgress(0.5);
        return "file_big";
      });
      const seen: number[] = [];
      await uploadOne(big, "w1", (p) => seen.push(p));
      expect(seen).toContain(0.5);
    });

    // Retrying a 122 MB video from part 1 is wasteful, and re-initing spawns a
    // SECOND session whose slot is held for 15 minutes - so a retry storm can
    // lock the account out of transfers. The session is handed back to the
    // caller to store on the item instead.
    it("reports its session so a retry can resume instead of re-initing", async () => {
      (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
      mockUploadResumable.mockResolvedValue("file_big");
      const onSession = jest.fn();

      await uploadOne(big, "w1", () => {}, { onSession });

      expect(onSession).toHaveBeenCalledWith({
        sessionId: "s1",
        fileSize: 122 * 1024 * 1024,
        partSize: 10 * 1024 * 1024,
        partUploadUrl: "/api/upload/s1/part",
        completeUrl: "/api/upload/s1/complete",
        statusUrl: "/api/upload/s1/status",
      });
    });

    it("resumes a stored session without touching init at all", async () => {
      const stored = {
        sessionId: "s1", partSize: 10 * 1024 * 1024,
        partUploadUrl: "/api/upload/s1/part",
        completeUrl: "/api/upload/s1/complete",
        statusUrl: "/api/upload/s1/status",
      };
      mockUploadResumable.mockResolvedValue("file_big");

      await uploadOne({ ...big, resumableSession: stored }, "w1", () => {});

      expect(apiRequest as jest.Mock).not.toHaveBeenCalled();
      expect(mockUploadResumable).toHaveBeenCalledWith(big2(stored), "w1", expect.any(Function), { savedSession: stored });
    });

    // A stored session the server has already swept would fail forever, so it is
    // dropped and the next retry re-inits. Nothing else may cost the parts that
    // are up: a phone that was offline for a minute sent a whole video again.
    const stored = {
      sessionId: "s1", partSize: 10, partUploadUrl: "/p", completeUrl: "/c", statusUrl: "/s",
    };
    const resumeFails = async (error: Error) => {
      mockUploadResumable.mockRejectedValue(error);
      const onSession = jest.fn();
      await expect(uploadOne({ ...big, resumableSession: stored }, "w1", () => {}, { onSession })).rejects.toBe(error);
      return onSession.mock.calls;
    };

    it.each<[string, Error]>([
      ["says that it is over", new ApiError("Upload session is no longer active - start the upload again", 409)],
      ["refuses the file for its size", new ApiError("File too large", 413)],
    ])("drops the stored session when the server %s", async (_what, error) => {
      expect(await resumeFails(error)).toEqual([[null]]);
    });

    // Without a second press: the retry is the person's word that they want the file up.
    describe.each<[string, Error]>([
      ["does not know the session any more", new UploadHttpError("Part 1 upload failed (404)", 404)],
      ["has thrown its parts away", new ApiError("Upload session is no longer available - start the upload again", 404, "upload_session_gone")],
    ])("when the server %s", (_what, gone) => {
      const retry = (onSession: jest.Mock, signal?: AbortSignal) => uploadOne({ ...big, resumableSession: stored }, "w1", () => {}, { onSession, signal });

      it("starts a new upload in the same try", async () => {
        (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
        mockUploadResumable.mockRejectedValueOnce(gone).mockResolvedValueOnce("file_big");
        const onSession = jest.fn();
        await expect(retry(onSession)).resolves.toEqual({ fileId: "file_big", sizeBytes: null });
        expect(onSession.mock.calls).toEqual([[null], [expect.objectContaining({ partUploadUrl: "/api/upload/s1/part" })]]);
        expect(mockUploadResumable.mock.calls[1][3].savedSession.partUploadUrl).toBe("/api/upload/s1/part");
      });

      it("does so once", async () => {
        (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
        mockUploadResumable.mockRejectedValue(gone);
        await expect(retry(jest.fn())).rejects.toBe(gone);
        expect(mockUploadResumable).toHaveBeenCalledTimes(2);
        expect(apiRequest as jest.Mock).toHaveBeenCalledTimes(1);
      });

      it("opens nothing for an upload that was cancelled meanwhile", async () => {
        const cancel = new AbortController();
        mockUploadResumable.mockImplementation(async () => { cancel.abort(); throw gone; });
        const onSession = jest.fn();
        await expect(retry(onSession, cancel.signal)).rejects.toBeInstanceOf(UploadCancelledError);
        expect(onSession.mock.calls).toEqual([[null]]);
        expect(apiRequest as jest.Mock).not.toHaveBeenCalled();
      });
    });

    it.each<[string, Error]>([
      ["the connection broke", new NoAnswerError("The network connection was lost", false)],
      ["the phone is offline", new ApiError("Network request failed", 0)],
      ["the server failed", new UploadHttpError("Part 3 upload failed (500)", 500)],
      ["the workspace is being moved", new ApiError("Workspace is being moved, retry shortly", 503)],
      ["there were too many requests", new ApiError("Too many requests", 429)],
      ["the sign-in ran out", new UploadHttpError("Part 3 upload failed (401)", 401)],
      ["a check in front of the server stopped it", new UploadHttpError("Part 3 upload failed (403)", 403)],
      ["somebody pressed Stop", new UploadCancelledError()],
      ["a part could not be written on the phone", new Error("No space left on device")],
    ])("keeps the stored session when %s", async (_what, error) => {
      expect(await resumeFails(error)).toEqual([]);
    });

    it("never opens a native single-PUT task for it", async () => {
      (apiRequest as jest.Mock).mockResolvedValue(resumableInit);
      mockUploadResumable.mockResolvedValue("file_big");
      await uploadOne(big, "w1", () => {});
      expect(FS.createUploadTask).not.toHaveBeenCalled();
    });

    // An older API that flags a file resumable but sends no part URLs would
    // otherwise have uploadResumable PUT parts at "undefined/1".
    it("refuses clearly when the server flags it resumable but sends no part URLs", async () => {
      (apiRequest as jest.Mock).mockResolvedValue({
        ok: true, session_id: "s1", upload_url: "/api/upload/s1",
        resumable: { part_size: 10, total_parts: 13 },
      });
      await expect(uploadOne(big, "w1", () => {})).rejects.toThrow(/resumable/i);
      expect(mockUploadResumable).not.toHaveBeenCalled();
    });
  });

  it("throws when the PUT returns an error status", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockResolvedValue({ status: 413, body: JSON.stringify({ ok: false, error: "Too large" }) });
    await expect(uploadOne(item, "w1", () => {})).rejects.toThrow("Too large");
  });
});

describe("uploadOne - the server's own byte count", () => {
  /**
   * H1 compares this with the local size and fails a short upload. Every other
   * spec in this suite stubs the parse away, so without this one the field
   * could be renamed server-side and the size check would quietly never fire.
   */
  const body201 = JSON.stringify({
    ok: true,
    file: {
      id: "file_123", name: "p.jpg", r2_key: "w1/file_123/p.jpg", size_bytes: 4096,
      mime_type: "image/jpeg", extension: ".jpg", region: "ap-southeast-2", version: 1, created_at: 1710000000,
    },
  });

  it("reads file.size_bytes out of the 201 the upload route returns", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    mockUploadAsync.mockResolvedValue({ status: 201, body: body201 });
    await expect(uploadOne(item, "w1", () => {})).resolves.toEqual({ fileId: "file_123", sizeBytes: 4096, version: 1 });
  });

  it("reports no count when the response omits it or it is not a number", async () => {
    (apiRequest as jest.Mock).mockResolvedValue({ ok: true, session_id: "s1", upload_url: "/api/upload/s1" });
    for (const file of [{ id: "f" }, { id: "f", size_bytes: "4096" }, { id: "f", size_bytes: null }]) {
      mockUploadAsync.mockResolvedValue({ status: 201, body: JSON.stringify({ ok: true, file }) });
      await expect(uploadOne(item, "w1", () => {})).resolves.toEqual({ fileId: "f", sizeBytes: null });
    }
  });
});

describe("sweepUploadCache", () => {
  beforeEach(() => jest.clearAllMocks());

  it("deletes only orphaned upload-* temp files", async () => {
    (FS.readDirectoryAsync as jest.Mock).mockResolvedValue(["upload-a", "other.txt", "upload-b"]);
    await sweepUploadCache();
    expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/upload-a", { idempotent: true });
    expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/upload-b", { idempotent: true });
    expect(FS.deleteAsync).not.toHaveBeenCalledWith("file:///cache/other.txt", { idempotent: true });
  });

  // A part file goes with its part, unless the app was killed in between. This
  // runs at launch, when a backup may already be sending parts of its own.
  it("deletes the part files a killed upload left behind, but none that may be in use", async () => {
    const now = Date.now() / 1000;
    const age: Record<string, number | null> = { bk_part_old_1: 25 * 3600, bk_part_now_2: 60, bk_part_gone_3: null };
    (FS.readDirectoryAsync as jest.Mock).mockResolvedValue(Object.keys(age));
    (FS.getInfoAsync as jest.Mock).mockImplementation(async (p: string) => {
      const a = age[p.replace("file:///cache/", "")];
      return a == null ? { exists: false } : { exists: true, modificationTime: now - a };
    });
    await sweepUploadCache();
    (FS.getInfoAsync as jest.Mock).mockImplementation(async () => ({ exists: true }));
    expect((FS.deleteAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(["file:///cache/bk_part_old_1"]);
  });

  it("leaves staged copies that the persisted upload queue still needs", async () => {
    (FS.readDirectoryAsync as jest.Mock).mockResolvedValue(["upload-share-up_1.pdf", "upload-a", "upload-share-up_2.pdf"]);
    await sweepUploadCache(new Set(["file:///cache/upload-share-up_1.pdf"]));
    expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/upload-a", { idempotent: true });
    expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/upload-share-up_2.pdf", { idempotent: true });
    expect(FS.deleteAsync).not.toHaveBeenCalledWith("file:///cache/upload-share-up_1.pdf", { idempotent: true });
  });
});
