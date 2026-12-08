import { layoutOf, storyDayKey, LAYOUT_LABEL_KEY } from "./layout";

describe("layoutOf", () => {
  it("passes the four kinds through", () => {
    for (const k of ["gallery", "trip", "story", "board"]) expect(layoutOf({ layout: k })).toBe(k);
  });
  it("falls back to gallery for missing or unknown values", () => {
    expect(layoutOf({})).toBe("gallery");
    expect(layoutOf({ layout: "collage" })).toBe("gallery");
    expect(layoutOf({ layout: null })).toBe("gallery");
    expect(layoutOf(null)).toBe("gallery");
  });
  it("has a label key per kind", () => {
    expect(Object.keys(LAYOUT_LABEL_KEY).sort()).toEqual(["board", "gallery", "story", "trip"]);
  });
});

describe("storyDayKey", () => {
  it("is the UTC date of taken_at", () => {
    expect(storyDayKey(Date.UTC(2025, 5, 14, 23, 30) / 1000)).toBe("2025-06-14");
    expect(storyDayKey(Date.UTC(2025, 5, 15, 0, 0) / 1000)).toBe("2025-06-15");
  });
});
