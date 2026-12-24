import { ApiError } from "@/api/errors";
import { addItems, createMusicList, getLibrary, isMusicNotEnabled, listMusic, ListFullError, PartialCreateError, recordPlay, reorderItems, setMembers, StaleOrderError } from "./api";

const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({
  ...jest.requireActual("@/api/errors"),
  apiRequest: (...a: unknown[]) => mockApiRequest(...a),
}));

beforeEach(() => mockApiRequest.mockReset());

describe("music api", () => {
  it("lists GET sends workspace_id in the query", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, lists: [] });
    await listMusic("ws1");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/music/lists?workspace_id=ws1");
    await listMusic("ws1", "playlist");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/music/lists?workspace_id=ws1&kind=playlist");
  });

  it("addItems splits 1200 ids into 500/500/200", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, added: 1 });
    const ids = Array.from({ length: 1200 }, (_, i) => `f${i}`);
    expect(await addItems("ws1", "l1", ids)).toBe(3);
    expect(mockApiRequest).toHaveBeenCalledTimes(3);
    const sizes = mockApiRequest.mock.calls.map((c) => c[1].body.file_ids.length);
    expect(sizes).toEqual([500, 500, 200]);
    expect(mockApiRequest.mock.calls[0][0]).toBe("/api/music/lists/l1/items");
    expect(mockApiRequest.mock.calls[0][1]).toMatchObject({ method: "POST", body: { workspace_id: "ws1" } });
  });

  it("reorder 409 stale_order throws StaleOrderError", async () => {
    mockApiRequest.mockRejectedValue(new ApiError("stale_order", 409, undefined, undefined, { error: "stale_order" }));
    await expect(reorderItems("ws1", "l1", ["a"])).rejects.toBeInstanceOf(StaleOrderError);
  });

  it("409 list_full throws ListFullError with the max", async () => {
    mockApiRequest.mockRejectedValue(new ApiError("list_full", 409, undefined, undefined, { error: "list_full", max: 5000 }));
    const err = await addItems("ws1", "l1", ["a"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ListFullError);
    expect((err as ListFullError).max).toBe(5000);
  });

  it("create with more than 500 songs adds the rest and reports a partial failure", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `f${i}`);
    mockApiRequest.mockResolvedValueOnce({ ok: true, list: { id: "l9" } }).mockRejectedValueOnce(new Error("boom"));
    const err = await createMusicList("ws1", { kind: "playlist", title: "T", fileIds: ids }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PartialCreateError);
    expect(mockApiRequest.mock.calls[0][1].body.file_ids).toHaveLength(500);
  });

  it("setMembers sends the list the edit started from only when it is given, and answers what was stored", async () => {
    const [can, dee] = [{ principal_type: "user" as const, principal_id: "can", role: "viewer" as const }, { principal_type: "user" as const, principal_id: "dee", role: "editor" as const }];
    const sent = (i: number) => JSON.parse(JSON.stringify(mockApiRequest.mock.calls[i][1].body)) as object;
    mockApiRequest.mockResolvedValueOnce({ ok: true, members: [dee] });
    expect(await setMembers("ws1", "l1", [can, dee], [can])).toEqual([dee]);
    expect(mockApiRequest.mock.calls[0][0]).toBe("/api/music/lists/l1/members");
    expect(sent(0)).toEqual({ workspace_id: "ws1", members: [can, dee], base: [can] });
    mockApiRequest.mockResolvedValue({ ok: true });
    await setMembers("ws1", "l1", [can], []);
    expect(sent(1)).toEqual({ workspace_id: "ws1", members: [can], base: [] });
    // An answer that carries no list says nothing about who is on it.
    expect(await setMembers("ws1", "l1", [can])).toBeNull();
    expect("base" in sent(2)).toBe(false);
  });

  it("isMusicNotEnabled maps 404 music_not_enabled only", () => {
    expect(isMusicNotEnabled(new ApiError("music_not_enabled", 404, undefined, undefined, { error: "music_not_enabled" }))).toBe(true);
    expect(isMusicNotEnabled(new ApiError("music_not_enabled", 404))).toBe(true);
    expect(isMusicNotEnabled(new ApiError("Not found", 404))).toBe(false);
    expect(isMusicNotEnabled(new ApiError("music_not_enabled", 403))).toBe(false);
  });

  it("getLibrary builds the query and recordPlay posts the body", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, view: "songs", items: [], next_cursor: null, total: 0 });
    await getLibrary("ws1", { view: "songs", top: true, limit: 500, cursor: "500" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/music/library?workspace_id=ws1&view=songs&top=1&cursor=500&limit=500");
    await recordPlay("ws1", "f1", "l1");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/music/plays", { method: "POST", body: { workspace_id: "ws1", file_id: "f1", list_id: "l1" } });
  });
});
