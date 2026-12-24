import { deleteDuplicates } from "./api";

type Answer = { status?: number; body: Record<string, unknown> };

/** Answers the batch-delete calls in turn; returns the ids each one carried. */
function serve(answers: Answer[]): string[][] {
  const sent: string[][] = [];
  (globalThis as { fetch: unknown }).fetch = jest.fn(async (_url: string, init: { body: string }) => {
    const { status = 200, body } = answers[sent.length];
    sent.push((JSON.parse(init.body) as { file_ids: string[] }).file_ids);
    return { status, ok: status < 400, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) };
  });
  return sent;
}
const ids = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`);

describe("deleteDuplicates", () => {
  it("reports what the server moved, not what was asked", async () => {
    const sent = serve([{ body: { ok: true, deleted: 1, deleted_ids: ["b"] } }]);
    await expect(deleteDuplicates("w1", ["a", "b", "c"])).resolves.toEqual({ deleted: 1, total: 3 });
    expect(sent).toEqual([["a", "b", "c"]]);
  });

  it("adds the answers of several requests up", async () => {
    const sent = serve([{ body: { ok: true, deleted: 499 } }, { body: { ok: true, deleted: 1 } }]);
    await expect(deleteDuplicates("w1", ids(501))).resolves.toEqual({ deleted: 500, total: 501 });
    expect(sent.map((s) => s.length)).toEqual([500, 1]);
  });

  it("still says how many went when a later request fails", async () => {
    serve([{ body: { ok: true, deleted: 500 } }, { status: 500, body: { ok: false, error: "Internal error" } }]);
    await expect(deleteDuplicates("w1", ids(501))).resolves.toEqual({ deleted: 500, total: 501 });
  });

  it("throws the reason when nothing went", async () => {
    serve([{ status: 403, body: { ok: false, error: "This file is locked and cannot be deleted" } }]);
    await expect(deleteDuplicates("w1", ["a"])).rejects.toThrow("This file is locked and cannot be deleted");
  });

  it("sends nothing for nothing", async () => {
    const sent = serve([]);
    await expect(deleteDuplicates("w1", [])).resolves.toEqual({ deleted: 0, total: 0 });
    expect(sent).toEqual([]);
  });

  it("counts a copy that was in the trash before as moved: it is where it was meant to go", async () => {
    serve([{ body: { ok: true, deleted: 1, deleted_ids: ["a"], already_trashed: 1 } }]);
    await expect(deleteDuplicates("w1", ["a", "b", "c"])).resolves.toEqual({ deleted: 2, total: 3 });
  });

  it("never reports more than it was asked for", async () => {
    serve([{ body: { ok: true, deleted: 2, deleted_ids: ["a", "b"], already_trashed: 1 } }]);
    await expect(deleteDuplicates("w1", ["a", "b"])).resolves.toEqual({ deleted: 2, total: 2 });
  });
});

describe("deleteDuplicates with Live Photos", () => {
  const live = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, live_video_id: `v${i}` }));

  it("takes the video along and counts the photo only", async () => {
    const sent = serve([{ body: { ok: true, deleted: 3, deleted_ids: ["f0", "f1", "v0"] } }]);
    await expect(deleteDuplicates("w1", ids(2), live(1))).resolves.toEqual({ deleted: 2, total: 2 });
    expect(sent).toEqual([["f0", "f1", "v0"]]);
  });

  it("a video the server left where it is does not make its photo a failure", async () => {
    serve([{ body: { ok: true, deleted: 1, deleted_ids: ["f0"] } }]);
    await expect(deleteDuplicates("w1", ids(1), live(1))).resolves.toEqual({ deleted: 1, total: 1 });
  });

  it("a video that went does not stand in for its photo, nor does one that was in the trash before", async () => {
    serve([
      { body: { ok: true, deleted: 1, deleted_ids: ["v0"] } },
      { body: { ok: true, deleted: 0, deleted_ids: [], already_trashed: 1 } },
    ]);
    await expect(deleteDuplicates("w1", ids(1), live(1))).resolves.toEqual({ deleted: 0, total: 1 });
    await expect(deleteDuplicates("w1", ids(1), live(1))).resolves.toEqual({ deleted: 0, total: 1 });
  });

  it("counts a photo that was in the trash before, video and all", async () => {
    serve([{ body: { ok: true, deleted: 2, deleted_ids: ["f0", "v0"], already_trashed: 2 } }]);
    await expect(deleteDuplicates("w1", ids(2), live(2))).resolves.toEqual({ deleted: 2, total: 2 });
  });

  it("counts and sends a video once when it was picked itself", async () => {
    const sent = serve([{ body: { ok: true, deleted: 2, deleted_ids: ["f0", "v0"] } }]);
    await expect(deleteDuplicates("w1", ["f0", "v0"], live(1))).resolves.toEqual({ deleted: 2, total: 2 });
    expect(sent).toEqual([["f0", "v0"]]);
  });

  it("never splits a photo and its video over two requests, and stays within 500 ids", async () => {
    const first = [...ids(250), ...live(250).map((f) => f.live_video_id)];
    const sent = serve([
      { body: { ok: true, deleted: 500, deleted_ids: first } },
      { status: 500, body: { ok: false, error: "Internal error" } },
    ]);
    await expect(deleteDuplicates("w1", ids(300), live(300))).resolves.toEqual({ deleted: 250, total: 300 });
    expect(sent[0]).toEqual(first);
    expect(sent[1]).toHaveLength(100);
    expect(sent[1].slice(50)).toEqual(sent[1].slice(0, 50).map((id) => id.replace("f", "v")));
  });

  it("believes an answer without ids only as far as it goes", async () => {
    serve([{ body: { ok: true } }, { body: { ok: true, deleted: 3 } }]);
    await expect(deleteDuplicates("w1", ids(2), live(2))).resolves.toEqual({ deleted: 2, total: 2 });
    await expect(deleteDuplicates("w1", ids(2), live(2))).resolves.toEqual({ deleted: 1, total: 2 });
  });
});
