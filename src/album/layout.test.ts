import { layoutOf, LAYOUT_LABEL_KEY } from "./layout";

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
