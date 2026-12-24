import { describeMoveOutcome, liveTwinIds, liveTwins, moveItems, runBulk } from "./bulkMove";
import type { T } from "@/i18n/translator";
import { ApiError } from "@/api/errors";

describe("runBulk", () => {
  it("runs every task, counts rejections instead of throwing, and keeps at most `limit` in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    const res = await runBulk([1, 2, 3, 4, 5], async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      if (n === 3) throw new Error("no");
      return n * 10;
    }, 2);
    expect(res).toEqual({ ok: 4, fail: 1, results: [10, 20, null, 40, 50] });
    expect(peak).toBe(2);
  });

  it("answers immediately for no items", async () => {
    expect(await runBulk([], async () => 1)).toEqual({ ok: 0, fail: 0, results: [] });
  });
});

const still = { id: "f1", name: "IMG.HEIC", live_video_id: "v1" };
const twin = { id: "v1", name: "IMG.MOV", live_video_id: null };
const plain = { id: "f2", name: "doc.pdf", live_video_id: null };

describe("liveTwinIds", () => {
  it("names the video of every selected still that is not itself selected", () => {
    expect(liveTwinIds([still, twin, plain], new Set(["f1", "f2"]))).toEqual(["v1"]);
  });
  it("names nothing when the video is already in the selection, or no still is", () => {
    expect(liveTwinIds([still, twin], new Set(["f1", "v1"]))).toEqual([]);
    expect(liveTwinIds([still, twin, plain], new Set(["f2"]))).toEqual([]);
  });
  it("names a video once when two stills share it, while liveTwins keeps both stills", () => {
    const jpg = { id: "f3", name: "IMG.JPG", live_video_id: "v1" };
    const selected = new Set(["f1", "f3"]);
    expect(liveTwinIds([still, jpg, twin], selected)).toEqual(["v1"]);
    expect(liveTwins([still, jpg, twin], selected)).toEqual([{ id: "v1", still: "f1" }, { id: "v1", still: "f3" }]);
  });
});

describe("moveItems", () => {
  it("moves files and folders to the destination and takes the twins along, uncounted", async () => {
    const moved: string[] = [];
    const out = await moveItems(
      { fileIds: ["f1", "f2"], folderIds: ["d1"] },
      "dest",
      [{ id: "v1", still: "f1" }],
      {
        moveFile: async (id, folderId) => { moved.push(`file:${id}->${folderId}`); },
        moveFolder: async (id, parentId) => { moved.push(`folder:${id}->${parentId}`); },
      },
    );
    expect(moved.sort()).toEqual(["file:f1->dest", "file:f2->dest", "file:v1->dest", "folder:d1->dest"]);
    expect(out).toEqual({ ok: 3, fail: 0, reasons: [], videosLeft: 0 });
  });

  /** A server that refuses the named files and keeps a list of what it was asked to move. */
  const server = (...refused: string[]) => {
    const asked: string[] = [];
    return {
      asked,
      deps: {
        moveFile: async (id: string) => { asked.push(id); if (refused.includes(id)) throw new Error("The file is locked"); },
        moveFolder: async () => {},
      },
    };
  };

  it("reports the videos that stayed behind, outside the counts and the reasons", async () => {
    const { deps } = server("v1", "v2");
    const twins = [{ id: "v1", still: "f1" }, { id: "v2", still: "f2" }, { id: "v3", still: "f3" }];
    expect(await moveItems({ fileIds: ["f1", "f2", "f3"], folderIds: [] }, "dest", twins, deps))
      .toEqual({ ok: 3, fail: 0, reasons: [], videosLeft: 2, videoReasons: ["The file is locked", "The file is locked"] });
  });

  // Moved alone, it would become the video of whatever photo has its name over there.
  it("leaves a video with its photo when the photo was refused", async () => {
    const { asked, deps } = server("f1");
    const twins = [{ id: "v1", still: "f1" }, { id: "v2", still: "f2" }];
    const out = await moveItems({ fileIds: ["f1", "f2"], folderIds: [] }, "dest", twins, deps);
    expect(asked.sort()).toEqual(["f1", "f2", "v2"]);
    expect(out).toEqual({ ok: 1, fail: 1, reasons: ["The file is locked"], videosLeft: 0 });
  });

  it("moves a video two stills share once, as soon as one of them went", async () => {
    const { asked, deps } = server("f1");
    const twins = [{ id: "v1", still: "f1" }, { id: "v1", still: "f3" }];
    await moveItems({ fileIds: ["f1", "f3"], folderIds: [] }, "dest", twins, deps);
    expect(asked.sort()).toEqual(["f1", "f3", "v1"]);
  });

  it("moves a video whose photo the caller did not name", async () => {
    const { asked, deps } = server("f1");
    await moveItems({ fileIds: ["f1", "f2"], folderIds: [] }, "dest", [{ id: "v1" }], deps);
    expect(asked.sort()).toEqual(["f1", "f2", "v1"]);
  });

  it("counts a refused item and keeps the server's message as the reason", async () => {
    const out = await moveItems(
      { fileIds: ["f2"], folderIds: ["d1", "d2"] },
      null,
      [],
      {
        moveFile: async () => {},
        moveFolder: async (id) => { if (id === "d2") throw new Error("Cannot move a folder into its own subfolder"); },
      },
    );
    expect(out).toEqual({ ok: 2, fail: 1, reasons: ["Cannot move a folder into its own subfolder"], videosLeft: 0 });
  });
});

describe("moveItems when an answer was lost", () => {
  const lost = () => new ApiError("Network request failed", 0);
  const there = () => new ApiError("File is already in this folder", 400, undefined, undefined, { error_code: "same_place" });
  /** A server that keeps where every file is, and loses the first `drop` answers for one of them. */
  function server(at: Record<string, string>, drop: { id: string; times: number; done: boolean }) {
    return jest.fn(async (id: string, to: string | null) => {
      const same = at[id] === to;
      const losing = drop.id === id && drop.times-- > 0;
      if (!same && (!losing || drop.done)) at[id] = to as string;
      if (losing) throw lost();
      if (same) throw there();
    });
  }
  const moveFolder = jest.fn();
  const pair = [{ id: "v", still: "a" }];

  it.each([["had moved it", true], ["never got it", false]])("asks once more when the server %s: both halves go", async (_s, done) => {
    const at = { a: "old", b: "old", v: "old" };
    const outcome = await moveItems({ fileIds: ["a", "b"], folderIds: [] }, "new", pair, { moveFile: server(at, { id: "a", times: 1, done }), moveFolder });
    expect(at).toEqual({ a: "new", b: "new", v: "new" });
    expect(outcome).toEqual({ ok: 2, fail: 0, reasons: [], videosLeft: 0 });
  });

  it("the same for the video's own answer", async () => {
    const at = { a: "old", v: "old" };
    const outcome = await moveItems({ fileIds: ["a"], folderIds: [] }, "new", pair, { moveFile: server(at, { id: "v", times: 1, done: true }), moveFolder });
    expect(at).toEqual({ a: "new", v: "new" });
    expect(outcome).toEqual({ ok: 1, fail: 0, reasons: [], videosLeft: 0 });
  });

  it("a second try finishes the half that is missing", async () => {
    const at = { a: "old", b: "old", v: "old" };
    const moveFile = server(at, { id: "a", times: 2, done: true });
    expect(await moveItems({ fileIds: ["a", "b"], folderIds: [] }, "new", pair, { moveFile, moveFolder })).toMatchObject({ ok: 1, fail: 1 });
    expect(at).toEqual({ a: "new", b: "new", v: "old" });
    expect(await moveItems({ fileIds: ["a", "b"], folderIds: [] }, "new", pair, { moveFile, moveFolder }))
      .toEqual({ ok: 1, fail: 1, reasons: ["File is already in this folder"], videosLeft: 0 });
    expect(at.v).toBe("new");
  });

  it("claims nothing when both were in the folder all along", async () => {
    const at = { a: "new", v: "new" };
    expect(await moveItems({ fileIds: ["a"], folderIds: [] }, "new", pair, { moveFile: server(at, { id: "", times: 0, done: true }), moveFolder }))
      .toEqual({ ok: 0, fail: 1, reasons: ["File is already in this folder"], videosLeft: 0 });
  });

  it("an older server says it without the code: a refusal, and the video stays", async () => {
    const moveFile = jest.fn(async () => { throw new ApiError("File is already in this folder", 400); });
    expect(await moveItems({ fileIds: ["a"], folderIds: [] }, "new", pair, { moveFile, moveFolder })).toMatchObject({ ok: 0, fail: 1, videosLeft: 0 });
    expect(moveFile).toHaveBeenCalledTimes(1);
  });
});

describe("liveTwins when two photos share a video", () => {
  const HEIC = { id: "heic", live_video_id: "mov", live_video_photo_id: "heic" };
  const JPG = { id: "jpg", live_video_id: "mov", live_video_photo_id: "heic" };
  it("only the photo the server names takes it along", () => {
    expect(liveTwins([HEIC, JPG], new Set(["jpg"]))).toEqual([]);
    expect(liveTwins([HEIC, JPG], new Set(["heic"]))).toEqual([{ id: "mov", still: "heic" }]);
    expect(liveTwins([HEIC, JPG], new Set(["heic", "jpg"]))).toEqual([{ id: "mov", still: "heic" }]);
  });
});

describe("describeMoveOutcome", () => {
  const t = ((key: string, values?: Record<string, string | number>) => `${key}${values ? " " + JSON.stringify(values) : ""}`) as unknown as T;

  it("reports a clean move as a success count", () => {
    expect(describeMoveOutcome({ ok: 3, fail: 0, reasons: [], videosLeft: 0 }, t)).toEqual({
      message: 'files.feedback.okPluralOneItemOtherItemsMoved {"ok":3}',
      kind: "success",
    });
  });

  it("names the server's reason alone when the only item failed", () => {
    expect(describeMoveOutcome({ ok: 0, fail: 1, reasons: ["Locked"], videosLeft: 0 }, t)).toEqual({ message: "Locked", kind: "error" });
  });

  it("falls back to a generic reason when the failure had no message", () => {
    expect(describeMoveOutcome({ ok: 0, fail: 1, reasons: [], videosLeft: 0 }, t)).toEqual({ message: "files.error.theFileCouldNotBeMoved", kind: "error" });
  });

  it("reports a partial move with counts and the most common reason", () => {
    expect(describeMoveOutcome({ ok: 2, fail: 2, reasons: ["A", "B", "B"], videosLeft: 0 }, t)).toEqual({
      message: 'files.error.okMovedFailNotMovedReason {"ok":2,"fail":2,"reason":"B"}',
      kind: "error",
    });
  });

  it("adds the videos that stayed behind on a line of their own, and is no success then", () => {
    expect(describeMoveOutcome({ ok: 3, fail: 0, reasons: [], videosLeft: 2 }, t)).toEqual({
      message: 'files.feedback.okPluralOneItemOtherItemsMoved {"ok":3}\nfiles.error.countLivePhotoVideosCouldNotBeMoved {"count":2}',
      kind: "error",
    });
    const taken = "A file with this name already exists in the target folder";
    expect(describeMoveOutcome({ ok: 1, fail: 0, reasons: [], videosLeft: 1, videoReasons: [taken] }, t).message.split("\n")[2]).toBe(taken);
    expect(describeMoveOutcome({ ok: 2, fail: 1, reasons: ["Locked"], videosLeft: 1 }, t).message)
      .toBe('files.error.okMovedFailNotMovedReason {"ok":2,"fail":1,"reason":"Locked"}\nfiles.error.countLivePhotoVideosCouldNotBeMoved {"count":1}');
  });
});
