import {
  GEOCODE_CONCURRENCY,
  PLACES_CACHE_FILE,
  __resetPlacesForTests,
  clearPlacesCache,
  geocoderAvailable,
  placeKey,
  resolvePlaces,
} from "./places";

const mockFiles = new Map<string, string>();
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  readAsStringAsync: jest.fn(async (path: string) => {
    const body = mockFiles.get(path);
    if (body === undefined) throw new Error("ENOENT");
    return body;
  }),
  writeAsStringAsync: jest.fn(async (path: string, body: string) => {
    mockFiles.set(path, body);
  }),
  deleteAsync: jest.fn(async (path: string) => {
    mockFiles.delete(path);
  }),
}));

const mockGeocode = jest.fn();
let mockHasNative = true;
jest.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "DosyaGeocoder" && mockHasNative ? { reverseGeocode: (...a: unknown[]) => mockGeocode(...a) } : null,
}));


const paris = { city: "Paris", region: "Île-de-France", country: "France", isoCountryCode: "FR" };

beforeEach(() => {
  mockFiles.clear();
  mockGeocode.mockReset();
  mockHasNative = true;
  __resetPlacesForTests();
});

describe("placeKey", () => {
  it("snaps coordinates to a grid of about 1 km", () => {
    expect(placeKey(48.85661, 2.35222)).toBe("48.86,2.35");
    expect(placeKey(48.8649, 2.3549)).toBe("48.86,2.35");
    expect(placeKey(48.8751, 2.35)).toBe("48.88,2.35");
  });

  it("treats -0 and 0 as the same cell", () => {
    expect(placeKey(-0.001, -0.002)).toBe("0.00,0.00");
  });
});

describe("resolvePlaces", () => {
  it("names every key and passes the language to the geocoder", async () => {
    mockGeocode.mockResolvedValue(paris);
    const out = await resolvePlaces(["48.86,2.35"], "fr");
    expect(mockGeocode).toHaveBeenCalledWith(48.86, 2.35, "fr");
    expect(out?.get("48.86,2.35")).toEqual(paris);
  });

  it("falls back to the subregion when there is no city, and keeps an empty answer as no place", async () => {
    mockGeocode.mockImplementation(async (lat: number) =>
      lat === 1 ? { subregion: "Kreis Nord", country: "Germany", isoCountryCode: "de" } : {},
    );
    const out = await resolvePlaces(["1.00,1.00", "2.00,2.00"], "en");
    expect(out?.get("1.00,1.00")).toEqual({ city: "Kreis Nord", region: null, country: "Germany", isoCountryCode: "DE" });
    expect(out?.get("2.00,2.00")).toBeNull();
  });

  it("asks once per key and keeps the answers for the next open, in memory and on disk", async () => {
    mockGeocode.mockResolvedValue(paris);
    await resolvePlaces(["48.86,2.35", "48.86,2.35"], "en");
    expect(mockGeocode).toHaveBeenCalledTimes(1);
    await resolvePlaces(["48.86,2.35"], "en");
    expect(mockGeocode).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockFiles.get(PLACES_CACHE_FILE) ?? "{}").entries["en|48.86,2.35"]).toEqual(paris);

    // A new launch: the memory is gone, the file is not.
    __resetPlacesForTests();
    const out = await resolvePlaces(["48.86,2.35"], "en");
    expect(mockGeocode).toHaveBeenCalledTimes(1);
    expect(out?.get("48.86,2.35")).toEqual(paris);
  });

  it("caches per language", async () => {
    mockGeocode.mockResolvedValue(paris);
    await resolvePlaces(["48.86,2.35"], "en");
    await resolvePlaces(["48.86,2.35"], "de");
    expect(mockGeocode).toHaveBeenCalledTimes(2);
  });

  it("never has more than two lookups in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    mockGeocode.mockImplementation(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return paris;
    });
    const keys = Array.from({ length: 9 }, (_, i) => `${i}.00,0.00`);
    const out = await resolvePlaces(keys, "en");
    expect(out?.size).toBe(9);
    expect(peak).toBe(GEOCODE_CONCURRENCY);
    expect(GEOCODE_CONCURRENCY).toBe(2);
  });

  it("answers null when a lookup fails (offline), keeping what it resolved for next time", async () => {
    mockGeocode.mockResolvedValueOnce(paris).mockRejectedValueOnce(new Error("network")).mockResolvedValue(paris);
    const out = await resolvePlaces(["1.00,1.00", "2.00,2.00", "3.00,3.00"], "en");
    expect(out).toBeNull();
    const cached = JSON.parse(mockFiles.get(PLACES_CACHE_FILE) ?? "{}").entries;
    expect(Object.keys(cached)).toContain("en|1.00,1.00");
    expect(Object.keys(cached)).not.toContain("en|2.00,2.00");
  });

  it("answers null without a geocoder in this build", async () => {
    mockHasNative = false;
    __resetPlacesForTests();
    expect(geocoderAvailable()).toBe(false);
    expect(await resolvePlaces(["1.00,1.00"], "en")).toBeNull();
    expect(mockGeocode).not.toHaveBeenCalled();
  });

  it("stops starting lookups once cancelled", async () => {
    let cancelled = false;
    mockGeocode.mockImplementation(async () => {
      cancelled = true;
      return paris;
    });
    const out = await resolvePlaces(["1.00,1.00", "2.00,2.00", "3.00,3.00", "4.00,4.00"], "en", () => cancelled);
    expect(out).toBeNull();
    expect(mockGeocode.mock.calls.length).toBeLessThanOrEqual(GEOCODE_CONCURRENCY);
  });

  it("forgets everything on sign-out", async () => {
    mockGeocode.mockResolvedValue(paris);
    await resolvePlaces(["48.86,2.35"], "en");
    await clearPlacesCache();
    expect(mockFiles.has(PLACES_CACHE_FILE)).toBe(false);
    await resolvePlaces(["48.86,2.35"], "en");
    expect(mockGeocode).toHaveBeenCalledTimes(2);
  });
});
