import { ApiError } from "@/api/errors";
import { addAlbumItems, archivePhotos, isAlbumSearchOff, mergeSearchItems, searchAlbum, searchAlbumPlace, createAlbum, getAlbumPlaces, getPlaceTrip, listAlbumCaptions, putAlbumCaption, updateAlbumLayout, InHomeFolderError, isAlbumNotEnabled, listAlbums, listPlaceTrips, removeAlbumItems, setAlbumMembers, unarchivePhotos } from "./api";
import { albumEnabledFor, albumSearchEnabledFor } from "./useAlbumEnabled";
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
