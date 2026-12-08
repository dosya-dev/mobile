import { ApiError } from "@/api/errors";
import { addAlbumItems, archivePhotos, createAlbum, getPlaceTrip, InHomeFolderError, isAlbumNotEnabled, listAlbums, listPlaceTrips, removeAlbumItems, setAlbumMembers, unarchivePhotos } from "./api";
import { albumEnabledFor } from "./useAlbumEnabled";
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
