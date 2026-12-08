import { t } from "@/lib/i18n";
import { placeLabel, tripCells, tripRange, tripTitle } from "./places";
import type { PlaceSection } from "./api";

describe("places helpers", () => {
  it("titles a trip with its places joined by a dot, plus how many more", () => {
    expect(tripTitle({ title_places: ["Kaş", "Kalkan"], extra_places: 2, places: [] }, t)).toBe("Kaş · Kalkan +2");
    expect(tripTitle({ title_places: ["Kaş"], extra_places: 0, places: [] }, t)).toBe("Kaş");
  });

  it("reads a country-only place as the country in the app language, in the title and the section heading", () => {
    const places = [
      { key: "IS", name: "Iceland", country_code: "IS", country: "Iceland", count: 3 },
      { key: "TR:Kaş", name: "Kaş", country_code: "TR", country: "Türkiye", count: 2 },
    ];
    const trip = { title_places: ["Iceland", "Kaş"], extra_places: 0, places };
    expect(tripTitle(trip, t, "tr")).toBe("İzlanda · Kaş");
    expect(tripTitle(trip, t, "en")).toBe("Iceland · Kaş");
    expect(placeLabel(places[0], t, "tr")).toBe("İzlanda");
    expect(placeLabel(places[0], t, "en")).toBe("Iceland");
    expect(placeLabel(places[1], t, "tr")).toBe("Kaş");
  });

  it("shows the translated label for the unnamed place (key unknown), never the server's English", () => {
    const tDe = ((k: string, v?: Record<string, unknown>) => (k === "album.label.unnamedPlace" ? "Unbenannter Ort" : t(k as never, v as never))) as typeof t;
    expect(placeLabel({ key: "TR:Kaş", name: "Kaş" }, tDe)).toBe("Kaş");
    expect(placeLabel({ key: "unknown", name: "Unnamed place" }, tDe)).toBe("Unbenannter Ort");
    expect(placeLabel({ key: "x", name: "" }, tDe)).toBe("Unbenannter Ort");
    const places = [{ key: "unknown", name: "Unnamed place", country_code: null, country: null, count: 2 }];
    expect(tripTitle({ title_places: ["Unnamed place"], extra_places: 0, places }, tDe)).toBe("Unbenannter Ort");
  });

  it("writes one date for a single day and a range otherwise, from calendar days", () => {
    expect(tripRange("2025-07-12", "2025-07-12", false)).not.toMatch(/–/);
    const range = tripRange("2025-07-12", "2025-07-15", true);
    expect(range).toMatch(/12/);
    expect(range).toMatch(/15/);
    expect(range).toMatch(/2025/);
    expect(tripRange("2025-07-12", "2025-07-15", false)).not.toMatch(/2025/);
    expect(tripRange("2025-12-28", "2026-01-03", false)).toMatch(/2025.*2026/);
  });

  it("lays sections out as a header then a full-width-padded run of tiles", () => {
    const item = (id: string) => ({ id }) as never;
    const sections: PlaceSection[] = [
      { key: "a", name: "Kaş", country_code: "TR", country: "Türkiye", from: 1, to: 2, from_day: "2025-07-12", to_day: "2025-07-13", count: 4, items: [item("p1"), item("p2"), item("p3"), item("p4")] },
      { key: "unknown", name: "Unnamed place", country_code: null, country: null, from: 3, to: 4, from_day: "2025-07-14", to_day: "2025-07-14", count: 1, items: [item("p5")] },
    ];
    const { cells, headers } = tripCells(sections, 3, t);
    expect(headers).toEqual([0, 7]);
    expect(cells.map((c) => c.t)).toEqual(["header", "file", "file", "file", "file", "pad", "pad", "header", "file", "pad", "pad"]);
    expect(cells[7]).toMatchObject({ t: "header", count: 1 });
    expect((cells[7] as { title: string }).title).toMatch(/^Unnamed place · /);
    expect((cells[0] as { title: string }).title).toMatch(/^Kaş · /);
  });
});

describe("country names without Intl.DisplayNames (Hermes)", () => {
  const original = Intl.DisplayNames;
  beforeEach(() => { (Intl as { DisplayNames?: unknown }).DisplayNames = undefined; });
  afterEach(() => { (Intl as { DisplayNames?: unknown }).DisplayNames = original; });

  it("reads a country-only place from the language's table", () => {
    const place = { key: "IS", name: "Iceland" };
    expect(placeLabel(place, t, "tr")).toBe("İzlanda");
    expect(placeLabel(place, t, "en")).toBe("Iceland");
    expect(placeLabel(place, t, "ja")).toBe("アイスランド");
  });

  it("falls back to the server's name for a code the table lacks", () => {
    expect(placeLabel({ key: "ZZ", name: "Nowhere" }, t, "tr")).toBe("Nowhere");
  });
});
