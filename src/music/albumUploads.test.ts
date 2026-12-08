import { createOrderedAdder, watchAlbumUploads } from "./albumUploads";
import { useUploadStore } from "@/upload/store";
import type { UploadItem } from "@/upload/types";

const up = (id: string, over: Partial<UploadItem> = {}): UploadItem => ({ id, name: `${id}.mp3`, uri: "file:///x", size: 1, mime: "audio/mpeg", folderId: "F", workspaceId: "w", status: "uploading", progress: 0.5, ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("createOrderedAdder", () => {
  it("adds only the resolved prefix, in pick order", async () => {
    const add = jest.fn().mockResolvedValue(undefined);
    const a = createOrderedAdder(3, add);
    a.resolve(2, "f3");
    a.resolve(1, "f2");
    await a.idle();
    expect(add).not.toHaveBeenCalled();
    a.resolve(0, "f1");
    await a.idle();
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(["f1", "f2", "f3"]);
  });

  it("skips failed slots without blocking later ones", async () => {
    const add = jest.fn().mockResolvedValue(undefined);
    const a = createOrderedAdder(3, add);
    a.resolve(0, "f1");
    a.resolve(1, null);
    a.resolve(2, "f3");
    await a.idle();
    expect(add.mock.calls.flatMap((c) => c[0])).toEqual(["f1", "f3"]);
  });

  it("reports a failed add", async () => {
    const a = createOrderedAdder(1, jest.fn().mockRejectedValue(new Error("x")));
    a.resolve(0, "f1");
    expect(await a.idle()).toEqual({ addFailed: true });
  });
});

describe("watchAlbumUploads", () => {
  beforeEach(() => useUploadStore.getState().clear());

  it("finishes uploads out of order and still adds in picked order", async () => {
    const add = jest.fn().mockResolvedValue(1);
    const onFinished = jest.fn();
    useUploadStore.getState().enqueue([up("u1"), up("u2")]);
    watchAlbumUploads({ slots: [{ uploadId: "u1" }, { uploadId: "u2" }], add, onFinished });
    useUploadStore.getState().patch("u2", { status: "done", fileId: "f2", progress: 1 });
    await flush();
    expect(add).not.toHaveBeenCalled();
    useUploadStore.getState().patch("u1", { status: "done", fileId: "f1", progress: 1 });
    await flush();
    expect(add.mock.calls.flatMap((c) => c[0])).toEqual(["f1", "f2"]);
    expect(onFinished).toHaveBeenCalledWith({ failedUploads: 0, addFailed: false });
  });

  it("counts a failed upload and sets the cover when it lands", async () => {
    const add = jest.fn().mockResolvedValue(1);
    const onCover = jest.fn();
    const onFinished = jest.fn();
    useUploadStore.getState().enqueue([up("c"), up("u1"), up("u2")]);
    watchAlbumUploads({ slots: [{ uploadId: "u1" }, { uploadId: "u2" }, { fileId: "ex" }], coverUploadId: "c", add, onCover, onFinished });
    useUploadStore.getState().patch("u1", { status: "error" });
    useUploadStore.getState().patch("u2", { status: "done", fileId: "f2" });
    useUploadStore.getState().patch("c", { status: "done", fileId: "img" });
    await flush();
    expect(onCover).toHaveBeenCalledWith("img");
    expect(add.mock.calls.flatMap((c) => c[0])).toEqual(["f2", "ex"]);
    expect(onFinished).toHaveBeenCalledWith({ failedUploads: 1, addFailed: false });
  });
});
