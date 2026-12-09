jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());

import * as FS from "expo-file-system";
import { tinyCitiesBin } from "@/test-support/vaultAlbumFixtures";
import { loadPlaceIndex, __placesCheckDone, __resetPlaceIndex, PLACES_REFRESH_MS } from "./places";

const files = (FS as unknown as { __files: Map<string, Uint8Array> }).__files;

function okResponse(body: Uint8Array, etag = '"abc123"') {
  return {
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h.toLowerCase() === "etag" ? etag : null) },
    arrayBuffer: async () => body.slice().buffer,
  };
}

describe("loadPlaceIndex", () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    files.clear();
    __resetPlaceIndex();
    fetchMock = jest.fn(async () => okResponse(tinyCitiesBin()));
    global.fetch = fetchMock as never;
  });
  afterAll(() => { global.fetch = realFetch; });

  it("fetches exactly /api/places/cities.bin, with no query, body or credentials, and builds the index", async () => {
    const idx = await loadPlaceIndex();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/^https?:\/\/[^?#]+\/api\/places\/cities\.bin$/);
    expect(init).toEqual({ method: "GET", credentials: "omit" });
    expect(idx.nearestPlace(38.72, -9.14)?.name).toBe("Lisbon");
  });

  it("keeps the list in the ordinary cache (not the Vault cache) under its etag", async () => {
    await loadPlaceIndex();
    expect([...files.keys()].sort()).toEqual(["file:///cache/places/cities-abc123.bin", "file:///cache/places/cities.meta"]);
  });

  it("memoises within the session", async () => {
    await Promise.all([loadPlaceIndex(), loadPlaceIndex()]);
    await loadPlaceIndex();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reuses the cached file on a later launch without asking the network", async () => {
    await loadPlaceIndex();
    __resetPlaceIndex();
    const idx = await loadPlaceIndex();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(idx.nearestPlace(41.15, -8.62)?.name).toBe("Porto");
  });

  it("replaces a corrupt cached file with a fresh download", async () => {
    files.set("file:///cache/places/cities-old.bin", new Uint8Array([1, 2, 3]));
    await loadPlaceIndex();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([...files.keys()].sort()).toEqual(["file:///cache/places/cities-abc123.bin", "file:///cache/places/cities.meta"]);
  });

  it("after a day, asks once with If-None-Match: a 304 keeps the cached list and stamps the check", async () => {
    const now = jest.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    await loadPlaceIndex();
    __resetPlaceIndex();
    // Within the day: no request.
    now.mockReturnValue(1_000_000 + PLACES_REFRESH_MS - 1);
    await loadPlaceIndex();
    await __placesCheckDone();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    __resetPlaceIndex();
    now.mockReturnValue(1_000_000 + PLACES_REFRESH_MS + 5);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 304, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });
    const idx = await loadPlaceIndex();
    await __placesCheckDone();
    expect(idx.nearestPlace(38.72, -9.14)?.name).toBe("Lisbon");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toMatch(/\/api\/places\/cities\.bin$/);
    expect(init).toEqual({ method: "GET", credentials: "omit", headers: { "If-None-Match": '"abc123"' } });
    // Stamped: the next launch the same day asks nothing.
    __resetPlaceIndex();
    await loadPlaceIndex();
    await __placesCheckDone();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it("a changed list (200 with a new ETag) replaces the cached file", async () => {
    const now = jest.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    await loadPlaceIndex();
    __resetPlaceIndex();
    now.mockReturnValue(1_000_000 + PLACES_REFRESH_MS + 5);
    fetchMock.mockResolvedValueOnce(okResponse(tinyCitiesBin(), '"def456"'));
    await loadPlaceIndex();
    await __placesCheckDone();
    expect([...files.keys()].sort()).toEqual(["file:///cache/places/cities-def456.bin", "file:///cache/places/cities.meta"]);
    now.mockRestore();
  });

  it("a failure clears the memo so the next call tries again", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });
    await expect(loadPlaceIndex()).rejects.toThrow("cities.bin: 503");
    await expect(loadPlaceIndex()).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
