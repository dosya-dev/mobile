import { ApiError } from "@/api/errors";
import { addAlbumItems, archivePhotos, isAlbumSearchOff, mergeSearchItems, searchAlbum, searchAlbumPlace, createAlbum, getAlbumPlaces, getPlaceTrip, listAlbumCaptions, putAlbumCaption, updateAlbumLayout, InHomeFolderError, isAlbumNotEnabled, listAlbums, listPlaceTrips, removeAlbumItems, setAlbumMembers, unarchivePhotos } from "./api";
import { albumEnabledFor, albumLinksEnabledFor, albumMemoriesEnabledFor, albumSearchEnabledFor } from "./useAlbumEnabled";
import { albumOnboardedKey, hasSeenAlbumOnboarding } from "./onboardingState";

const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({
  ...jest.requireActual("@/api/errors"),
  apiRequest: (...a: unknown[]) => mockApiRequest(...a),
}));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [] }) }));
const mockGetItem = jest.fn();
jest.mock("expo-secure-store", () => ({ getItemAsync: (...a: unknown[]) => mockGetItem(...a), setItemAsync: jest.fn() }));

beforeEach(() => mockApiRequest.mockReset());

describe("album api", () => {
  it("names the workspace on every call", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, albums: [], album: { id: "alb_1" }, added: 2, changed: 1 });
    await listAlbums("w1");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums?workspace_id=w1");
    await createAlbum("w1", { title: "Kaş", fileIds: [] });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums", { method: "POST", body: { workspace_id: "w1", title: "Kaş" } });
    expect(await addAlbumItems("w1", "alb_1", ["f1", "f2"])).toBe(2);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/items", { method: "POST", body: { workspace_id: "w1", file_ids: ["f1", "f2"] } });
    await setAlbumMembers("w1", "alb_1", [{ principal_type: "workspace", principal_id: "w1", role: "viewer" }]);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/members", { method: "PUT", body: { workspace_id: "w1", members: [{ principal_type: "workspace", principal_id: "w1", role: "viewer" }] } });
    await archivePhotos("w1", ["f1"]);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/photos/archive", { method: "POST", body: { workspace_id: "w1", file_ids: ["f1"] } });
    await unarchivePhotos("w1", ["f1"]);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/photos/archive", { method: "DELETE", body: { workspace_id: "w1", file_ids: ["f1"] } });
  });

  it("setAlbumMembers sends the list the edit started from only when it is given, and answers what was stored", async () => {
    const [can, dee] = [{ principal_type: "user" as const, principal_id: "can", role: "viewer" as const }, { principal_type: "user" as const, principal_id: "dee", role: "editor" as const }];
    const sent = () => JSON.parse(JSON.stringify(mockApiRequest.mock.calls[mockApiRequest.mock.calls.length - 1][1].body)) as object;
    mockApiRequest.mockResolvedValue({ ok: true, members: [dee] });
    expect(await setAlbumMembers("w1", "alb_1", [can, dee], [can])).toEqual([dee]);
    expect(sent()).toEqual({ workspace_id: "w1", members: [can, dee], base: [can] });
    // An empty list is a list: "nobody was on it" is not the same as "not told".
    await setAlbumMembers("w1", "alb_1", [can], []);
    expect(sent()).toEqual({ workspace_id: "w1", members: [can], base: [] });
    // An answer that carries no list says nothing about who is on the album.
    mockApiRequest.mockResolvedValue({ ok: true });
    expect(await setAlbumMembers("w1", "alb_1", [can])).toBeNull();
    expect("base" in sent()).toBe(false);
  });

  it("isAlbumNotEnabled is true only for a 404 album_not_enabled", () => {
    expect(isAlbumNotEnabled(new ApiError("album_not_enabled", 404))).toBe(true);
    expect(isAlbumNotEnabled(new ApiError("Trip not found", 404))).toBe(false);
    expect(isAlbumNotEnabled(new ApiError("album_not_enabled", 403))).toBe(false);
    expect(isAlbumNotEnabled(new Error("album_not_enabled"))).toBe(false);
  });

  it("asks for places trips with the device's offset east of UTC", async () => {
    const tz = String(-new Date().getTimezoneOffset());
    mockApiRequest.mockResolvedValue({ ok: true, trips: [{ id: "100-200" }] });
    expect(await listPlaceTrips("w1")).toEqual({ trips: [{ id: "100-200" }], truncated: false });
    expect(mockApiRequest).toHaveBeenLastCalledWith(`/api/albums/places?workspace_id=w1&tz_offset=${encodeURIComponent(tz)}`);
    mockApiRequest.mockResolvedValue({ ok: true });
    expect(await listPlaceTrips("w1")).toEqual({ trips: [], truncated: false });
    mockApiRequest.mockResolvedValue({ ok: true, trips: [], truncated: true });
    expect((await listPlaceTrips("w1")).truncated).toBe(true);

    mockApiRequest.mockResolvedValue({ ok: true, trip: { id: "100-200" }, sections: [{ key: "k" }] });
    expect(await getPlaceTrip("w1", "100-200")).toEqual({ trip: { id: "100-200" }, sections: [{ key: "k" }] });
    expect(mockApiRequest).toHaveBeenLastCalledWith(`/api/albums/places/trip?workspace_id=w1&id=100-200&tz_offset=${encodeURIComponent(tz)}`);
  });

  it("turns a 409 in_home_folder into InHomeFolderError naming the held photos", async () => {
    mockApiRequest.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["f2"] }));
    const err = await removeAlbumItems("w1", "alb_1", ["f1", "f2"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InHomeFolderError);
    expect((err as InHomeFolderError).fileIds).toEqual(["f2"]);
  });

  it("a 409 whose body names no file_ids holds nothing, never every requested id", async () => {
    mockApiRequest.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder" }));
    const err = await removeAlbumItems("w1", "alb_1", ["f1", "f2"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InHomeFolderError);
    expect((err as InHomeFolderError).fileIds).toEqual([]);
  });

  it("passes any other failure through unchanged", async () => {
    const boom = new ApiError("Forbidden", 403);
    mockApiRequest.mockRejectedValue(boom);
    await expect(removeAlbumItems("w1", "alb_1", ["f1"])).rejects.toBe(boom);
  });
});

describe("albumEnabledFor", () => {
  const on = { album_enabled: 1, e2ee_mode: 0 };
  it("needs the switch, a plain workspace and access_album", () => {
    expect(albumEnabledFor(on, { access_album: true })).toBe(true);
    expect(albumEnabledFor({ ...on, album_enabled: 0 }, { access_album: true })).toBe(false);
    expect(albumEnabledFor({ e2ee_mode: 0 }, { access_album: true })).toBe(false);
    expect(albumEnabledFor({ ...on, e2ee_mode: 1 }, { access_album: true })).toBe(false);
    expect(albumEnabledFor(on, { access_album: false })).toBe(false);
    expect(albumEnabledFor(on, {})).toBe(false);
  });
  it("fails closed while the permission map is still loading", () => {
    expect(albumEnabledFor(on, undefined)).toBe(false);
    expect(albumEnabledFor(null, { access_album: true })).toBe(false);
  });
});

describe("album intro flag", () => {
  it("is one SecureStore-safe key per workspace", () => {
    expect(albumOnboardedKey("ws_abc")).toBe("album.onboarded.ws_abc");
    expect(albumOnboardedKey("a b/c")).toMatch(/^[A-Za-z0-9._-]+$/);
  });
  it("reads as seen when storage fails, so nobody is stuck in the intro", async () => {
    mockGetItem.mockRejectedValueOnce(new Error("keychain"));
    expect(await hasSeenAlbumOnboarding("w1")).toBe(true);
    mockGetItem.mockResolvedValueOnce(null);
    expect(await hasSeenAlbumOnboarding("w1")).toBe(false);
  });
});

describe("album kinds api", () => {
  it("createAlbum sends layout only when given", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, album: { id: "a" } });
    await createAlbum("w1", { title: "T", layout: "trip" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums", { method: "POST", body: { workspace_id: "w1", title: "T", layout: "trip" } });
    await createAlbum("w1", { title: "T" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums", { method: "POST", body: { workspace_id: "w1", title: "T" } });
  });
  it("updateAlbumLayout PATCHes and returns the row", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, album: { id: "a", layout: "story" } });
    const row = await updateAlbumLayout("w1", "a", "story");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/a", { method: "PATCH", body: { workspace_id: "w1", layout: "story" } });
    expect(row.layout).toBe("story");
  });
  it("captions list and put", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, captions: [{ day: "2025-06-14", caption: "Hi" }] });
    expect(await listAlbumCaptions("w1", "a")).toEqual([{ day: "2025-06-14", caption: "Hi" }]);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/a/captions?workspace_id=w1");
    mockApiRequest.mockResolvedValue({ ok: true });
    await putAlbumCaption("w1", "a", "2025-06-14", "Yo");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/a/captions/2025-06-14", { method: "PUT", body: { workspace_id: "w1", caption: "Yo" } });
    mockApiRequest.mockResolvedValue({ ok: true });
    expect(await listAlbumCaptions("w1", "a")).toEqual([]);
  });
  it("getAlbumPlaces maps no_location and sends tz_offset", async () => {
    const tz = String(-new Date().getTimezoneOffset());
    mockApiRequest.mockResolvedValue({ ok: true, sections: [{ key: "k" }], no_location: [{ id: "f1" }], truncated: true });
    const r = await getAlbumPlaces("w1", "a");
    expect(mockApiRequest).toHaveBeenLastCalledWith(`/api/albums/a/places?workspace_id=w1&tz_offset=${encodeURIComponent(tz)}`);
    expect(r.noLocation).toEqual([{ id: "f1" }]);
    expect(r.sections).toHaveLength(1);
    expect(r.truncated).toBe(true);
    mockApiRequest.mockResolvedValue({ ok: true });
    expect(await getAlbumPlaces("w1", "a")).toEqual({ sections: [], noLocation: [], truncated: false });
  });
});

describe("album search api", () => {
  const parsed = { text: "beach", range: { from: 100, to: 200 }, dateLabel: "2024", person: { id: "per_1", name: "Anna" }, countries: ["TR"] };

  it("searchAlbum sends q, the range, tz_offset and cc only - never the person", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, items: [{ id: "f1", archived: true }], next_cursor: "c2" });
    const r = await searchAlbum("w1", parsed, { cursor: "c1", idsOnly: true, tzOffset: 600 });
    const url: string = mockApiRequest.mock.calls[0][0];
    const params = new URLSearchParams(url.split("?")[1]);
    expect([...params.keys()].sort()).toEqual(["cc", "cursor", "from", "ids_only", "q", "to", "tz_offset", "workspace_id"]);
    expect(params.get("q")).toBe("beach");
    expect(params.get("cc")).toBe("TR");
    expect(params.get("tz_offset")).toBe("600");
    expect(params.get("ids_only")).toBe("1");
    expect(url).not.toMatch(/Anna|per_1|file_ids/);
    expect(r).toEqual({ places: [], albums: [], items: [{ id: "f1", archived: true }], nextCursor: "c2", content: { available: false, reason: null, can_enable: false, indexing_pending: 0 } });
  });

  it("searchAlbum passes the abort signal", async () => {
    mockApiRequest.mockResolvedValue({ ok: true });
    const c = new AbortController();
    await searchAlbum("w1", { ...parsed, person: null }, { signal: c.signal });
    expect(mockApiRequest.mock.calls[0][1]).toEqual({ signal: c.signal });
  });

  it("searchAlbumPlace names the key and the cursor", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, place: { key: "cc:TR", name: "Türkiye", country_code: "TR", country: "Türkiye" }, items: [], next_cursor: null, truncated: true });
    const r = await searchAlbumPlace("w1", "cc:TR", "c9");
    expect(mockApiRequest.mock.calls[0][0]).toMatch(/^\/api\/albums\/search\/place\?workspace_id=w1&key=cc%3ATR&tz_offset=-?\d+&cursor=c9$/);
    expect(r.truncated).toBe(true);
    expect(r.nextCursor).toBeNull();
  });

  it("mergeSearchItems drops ids already shown", () => {
    expect(mergeSearchItems([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }, { id: "c" }])).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  });

  it("isAlbumSearchOff covers album_not_enabled and album_search_not_enabled", () => {
    expect(isAlbumSearchOff(new ApiError("album_not_enabled", 404))).toBe(true);
    expect(isAlbumSearchOff(new ApiError("album_search_not_enabled", 404))).toBe(true);
    expect(isAlbumSearchOff(new ApiError("album_search_not_enabled", 429))).toBe(false);
    expect(isAlbumSearchOff(new ApiError("Not found", 404))).toBe(false);
  });

  it("albumSearchEnabledFor needs Album open and the search switch", () => {
    const perms = { access_album: true };
    expect(albumSearchEnabledFor({ album_enabled: 1, album_search_enabled: 1, e2ee_mode: 0 }, perms)).toBe(true);
    expect(albumSearchEnabledFor({ album_enabled: 1, album_search_enabled: 0, e2ee_mode: 0 }, perms)).toBe(false);
    expect(albumSearchEnabledFor({ album_enabled: 0, album_search_enabled: 1, e2ee_mode: 0 }, perms)).toBe(false);
    expect(albumSearchEnabledFor({ album_enabled: 1, album_search_enabled: 1, e2ee_mode: 1 }, perms)).toBe(false);
    expect(albumSearchEnabledFor({ album_enabled: 1, album_search_enabled: 1, e2ee_mode: 0 }, {})).toBe(false);
  });
});

describe("album api Memories", () => {
  const M = jest.requireActual("./api") as typeof import("./api");
  const path = (i = 0) => mockApiRequest.mock.calls[i][0] as string;

  it("getMemories sends the zone and the local date, and passes memories_off and cards through", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, memories_off: false, cards: [{ key: "otd:2023-12-09" }] });
    expect(await M.getMemories("w1", { tzOffset: 180, date: "2026-12-09" })).toEqual({ memories_off: false, cards: [{ key: "otd:2023-12-09" }] });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/memories?workspace_id=w1&tz_offset=180&date=2026-12-09");
  });

  it("getMemories defaults to this phone's zone (minutes east) and local date", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, memories_off: true });
    expect(await M.getMemories("w1")).toEqual({ memories_off: true, cards: [] });
    const p = new URLSearchParams(path().split("?")[1]);
    expect(p.get("tz_offset")).toBe(String(-new Date().getTimezoneOffset()));
    expect(p.get("date")).toBe(M.localDateParam());
  });

  it("localDateParam is the local calendar day, zero padded", () => {
    expect(M.localDateParam(new Date(2027, 0, 2, 23, 30))).toBe("2027-01-02");
    expect(M.localDateParam(new Date(2026, 11, 9, 0, 5))).toBe("2026-12-09");
  });

  it("getMemoryItems names the key, zone and date", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, card: { key: "trip:1-2" }, items: [{ id: "f1" }] });
    expect(await M.getMemoryItems("w1", "trip:1-2", { tzOffset: -300, date: "2026-12-08" })).toEqual({ card: { key: "trip:1-2" }, items: [{ id: "f1" }] });
    expect(path()).toBe("/api/albums/memories/items?workspace_id=w1&key=trip%3A1-2&tz_offset=-300&date=2026-12-08");
  });

  it("dismissMemory posts and undismissMemory deletes the key", async () => {
    mockApiRequest.mockResolvedValue({ ok: true });
    await M.dismissMemory("w1", "day:12-09");
    await M.undismissMemory("w1", "otd:2023-12-09");
    expect(mockApiRequest.mock.calls[0]).toEqual(["/api/albums/memories/dismiss", { method: "POST", body: { workspace_id: "w1", key: "day:12-09" } }]);
    expect(mockApiRequest.mock.calls[1]).toEqual(["/api/albums/memories/dismiss", { method: "DELETE", body: { workspace_id: "w1", key: "otd:2023-12-09" } }]);
  });

  it("hideFromMemories and unhideFromMemories send the ids, 500 per request", async () => {
    mockApiRequest.mockResolvedValue({ ok: true });
    await M.hideFromMemories("w1", Array.from({ length: 501 }, (_, i) => `f${i}`));
    expect(mockApiRequest).toHaveBeenCalledTimes(2);
    expect(mockApiRequest.mock.calls[0][0]).toBe("/api/albums/memories/hidden-files");
    expect(mockApiRequest.mock.calls[0][1].method).toBe("POST");
    expect(mockApiRequest.mock.calls[0][1].body.file_ids).toHaveLength(500);
    expect(mockApiRequest.mock.calls[1][1].body).toEqual({ workspace_id: "w1", file_ids: ["f500"] });
    await M.unhideFromMemories("w1", ["f1"]);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/memories/hidden-files", { method: "DELETE", body: { workspace_id: "w1", file_ids: ["f1"] } });
  });

  it("getMemoryPrefs reads the lists (empty when left out) and setMemoriesOff puts the switch", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, memories_off: true, hidden_days: ["12-09"], dismissed: [{ key: "month:2026-11", created_at: 1 }], hidden_files: [{ id: "f1" }] });
    expect(await M.getMemoryPrefs("w1")).toEqual({ memories_off: true, hidden_days: ["12-09"], dismissed: [{ key: "month:2026-11", created_at: 1 }], hidden_files: [{ id: "f1" }] });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/memories/prefs?workspace_id=w1");
    mockApiRequest.mockResolvedValue({ ok: true, memories_off: false });
    expect(await M.getMemoryPrefs("w1")).toEqual({ memories_off: false, hidden_days: [], dismissed: [], hidden_files: [] });
    await M.setMemoriesOff("w1", false);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/memories/prefs", { method: "PUT", body: { workspace_id: "w1", memories_off: false } });
  });

  it("isForbidden is a 403 only", () => {
    expect(M.isForbidden(new ApiError("Forbidden", 403))).toBe(true);
    expect(M.isForbidden(new ApiError("album_memories_not_enabled", 404))).toBe(false);
    expect(M.isForbidden(new Error("x"))).toBe(false);
  });

  it("albumMemoriesEnabledFor needs Album on and album_memories_enabled", () => {
    const yes = { access_album: true };
    expect(albumMemoriesEnabledFor({ album_enabled: 1, album_memories_enabled: 1 }, yes)).toBe(true);
    expect(albumMemoriesEnabledFor({ album_enabled: 1, album_memories_enabled: 0 }, yes)).toBe(false);
    expect(albumMemoriesEnabledFor({ album_enabled: 0, album_memories_enabled: 1 }, yes)).toBe(false);
    expect(albumMemoriesEnabledFor({ album_enabled: 1, album_memories_enabled: 1, e2ee_mode: 1 }, yes)).toBe(false);
    expect(albumMemoriesEnabledFor({ album_enabled: 1, album_memories_enabled: 1 }, { access_album: false })).toBe(false);
    expect(albumMemoriesEnabledFor({ album_enabled: 1, album_memories_enabled: 1 }, undefined)).toBe(false);
  });
});

describe("album share links api", () => {
  const M = jest.requireActual("./api") as typeof import("./api");
  const link = { id: "sl_1", url: "https://dosya.dev/s/t" };

  it("lists, creates and changes an album's links under the album route", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, links: [link], link });
    expect(await M.listAlbumLinks("w1", "alb_1")).toEqual([link]);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links?workspace_id=w1");
    expect(await M.createAlbumLink("w1", "alb_1", { strip_metadata: true, show_places: false })).toEqual(link);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links", { method: "POST", body: { workspace_id: "w1", strip_metadata: true, show_places: false } });
    expect(await M.updateAlbumLink("w1", "alb_1", "sl_1", { comments_on: false })).toEqual(link);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1", { method: "PATCH", body: { workspace_id: "w1", comments_on: false } });
    mockApiRequest.mockResolvedValue({ ok: true });
    expect(await M.listAlbumLinks("w1", "alb_1")).toEqual([]);
  });

  it("revokes through the share route", async () => {
    mockApiRequest.mockResolvedValue({ ok: true });
    await M.revokeAlbumLink("sl_1");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/shares/sl_1/revoke", { method: "POST" });
  });

  it("reads a link's thread (every photo by default, with a before cursor) and writes replies, deletes and blocks", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, comments: [{ id: "c1" }], older_cursor: "n2" });
    expect(await M.listLinkComments("w1", "alb_1", "sl_1")).toEqual({ comments: [{ id: "c1" }], older_cursor: "n2" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1/comments?workspace_id=w1&file_id=any");
    await M.listLinkComments("w1", "alb_1", "sl_1", { fileId: "f1", before: "n2" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1/comments?workspace_id=w1&file_id=f1&before=n2");
    mockApiRequest.mockResolvedValue({ ok: true });
    expect(await M.listLinkComments("w1", "alb_1", "sl_1")).toEqual({ comments: [], older_cursor: null });
    await M.replyLinkComment("w1", "alb_1", "sl_1", { body: "Thanks" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1/comments", { method: "POST", body: { workspace_id: "w1", body: "Thanks" } });
    await M.deleteLinkComment("w1", "alb_1", "sl_1", "c1");
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1/comments/c1?workspace_id=w1", { method: "DELETE", body: { workspace_id: "w1" } });
    await M.setVisitorBlocked("w1", "alb_1", "sl_1", "v1", true);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1/visitors/v1/block?workspace_id=w1", { method: "POST", body: { workspace_id: "w1" } });
    await M.setVisitorBlocked("w1", "alb_1", "sl_1", "v1", false);
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/albums/alb_1/links/sl_1/visitors/v1/block?workspace_id=w1", { method: "DELETE", body: { workspace_id: "w1" } });
  });

  it("albumLinksEnabledFor needs Album on, album_links_enabled and no end-to-end encryption", () => {
    const yes = { access_album: true };
    expect(albumLinksEnabledFor({ album_enabled: 1, album_links_enabled: 1 }, yes)).toBe(true);
    expect(albumLinksEnabledFor({ album_enabled: 1, album_links_enabled: 0 }, yes)).toBe(false);
    expect(albumLinksEnabledFor({ album_enabled: 1 }, yes)).toBe(false);
    expect(albumLinksEnabledFor({ album_enabled: 0, album_links_enabled: 1 }, yes)).toBe(false);
    expect(albumLinksEnabledFor({ album_enabled: 1, album_links_enabled: 1, e2ee_mode: 1 }, yes)).toBe(false);
    expect(albumLinksEnabledFor({ album_enabled: 1, album_links_enabled: 1 }, { access_album: false })).toBe(false);
    expect(albumLinksEnabledFor({ album_enabled: 1, album_links_enabled: 1 }, undefined)).toBe(false);
  });
});
