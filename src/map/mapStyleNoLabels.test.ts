import { buildMapStyle, buildMapStyleNoLabels } from "./mapStyle";

describe("buildMapStyleNoLabels", () => {
  it("drops the basemap's text layers but keeps the geometry and the glyphs the route's own labels need", () => {
    const full = buildMapStyle(false, true);
    const bare = buildMapStyleNoLabels(false, true);
    expect(full.layers.some((l) => l.type === "symbol")).toBe(true);
    expect(bare.layers.some((l) => l.type === "symbol")).toBe(false);
    expect(bare.layers.length).toBeGreaterThan(3);
    expect(bare.glyphs).toBe(full.glyphs);
  });
});
