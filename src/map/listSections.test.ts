import { mapListSections, mapPlaceSections, pinDay } from "./listSections";
import type { MapPin } from "./api";
import type { Place } from "./places";

const file = (id: string, extra: Partial<MapPin> = {}): MapPin => ({
  kind: "file", id, name: `${id}.jpg`, latitude: 1, longitude: 2, source: "exif", ...extra,
});

describe("map list sections", () => {
  it("reads the capture day from EXIF first, else the upload time", () => {
    expect(pinDay(file("a", { captured_at: "2026-07-14T09:30:00" }))).toBe("2026-07-14");
    const created = Math.floor(new Date(2025, 0, 2, 12).getTime() / 1000);
    expect(pinDay(file("b", { captured_at: null, created_at: created }))).toBe("2025-01-02");
    expect(pinDay(file("c"))).toBeNull();
  });

  it("puts folders first, days newest first with names sorted, and undated last", () => {
    const sections = mapListSections([
      file("b", { captured_at: "2026-07-14T09:00:00" }),
      { kind: "folder", id: "f1", name: "Trip", latitude: 0, longitude: 0, source: "ip" },
      file("a", { captured_at: "2026-07-14T10:00:00" }),
      file("old", { captured_at: "2024-01-01T00:00:00" }),
      file("nodate"),
    ]);
    expect(sections.map((s) => s.key)).toEqual(["folders", "2026-07-14", "2024-01-01", "undated"]);
    expect(sections[1].data.map((p) => p.id)).toEqual(["a", "b"]);
    expect(sections[1].day).toEqual(new Date(2026, 6, 14));
  });

  it("is empty for no pins", () => {
    expect(mapListSections([])).toEqual([]);
  });
});

describe("map list sections by place", () => {
  const at = (id: string, lat: number, lon: number, captured: string | null): MapPin =>
    file(id, { latitude: lat, longitude: lon, captured_at: captured });
  const places = new Map<string, Place | null>([
    ["48.86,2.35", { city: "Paris", region: "Île-de-France", country: "France", isoCountryCode: "FR" }],
    ["40.71,-74.01", { city: "New York", region: "NY", country: "United States", isoCountryCode: "US" }],
    ["10.00,10.00", null],
  ]);

  it("groups by city, newest place first, the country added only abroad, unnamed last", () => {
    const sections = mapPlaceSections(
      [
        at("p1", 48.856, 2.352, "2026-05-01T10:00:00"),
        at("ny", 40.712, -74.006, "2026-07-01T10:00:00"),
        { kind: "folder", id: "d1", name: "Trip", latitude: 48.856, longitude: 2.352, source: "ip" },
        at("p2", 48.857, 2.351, "2026-06-01T10:00:00"),
        at("sea", 10, 10, "2026-01-01T10:00:00"),
        at("lost", 1, 1, null),
      ],
      places,
      "US",
    );
    expect(sections.map((s) => s.key)).toEqual(["folders", "place:New York|US", "place:Paris|FR", "unplaced"]);
    expect(sections[1].place).toEqual({ name: "New York", country: null });
    expect(sections[2].place).toEqual({ name: "Paris", country: "France" });
    // Newest photo first inside a place.
    expect(sections[2].data.map((p) => p.id)).toEqual(["p2", "p1"]);
    expect(sections[3].place).toBe("unknown");
    expect(sections[3].data.map((p) => p.id)).toEqual(["sea", "lost"]);
  });

  it("names a place by its country alone without repeating it", () => {
    const sections = mapPlaceSections(
      [at("x", 5, 5, null)],
      new Map([["5.00,5.00", { city: null, region: null, country: "Iceland", isoCountryCode: "IS" }]]),
      "US",
    );
    expect(sections[0].place).toEqual({ name: "Iceland", country: null });
  });
});
