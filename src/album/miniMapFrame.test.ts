import { miniMapFrame, MINI_H, MINI_W } from "./miniMapFrame";

const inside = (p: { x: number; y: number }) => p.x >= 0 && p.x <= MINI_W && p.y >= 0 && p.y <= MINI_H;

/** Web Mercator forward projection, written independently: world px at `zoom` for a 512 px tile. */
function project(lng: number, lat: number, zoom: number) {
  const world = 512 * 2 ** zoom;
  const r = (lat * Math.PI) / 180;
  return { x: ((lng + 180) / 360) * world, y: ((1 - Math.log(Math.tan(Math.PI / 4 + r / 2)) / Math.PI) / 2) * world };
}

describe("miniMapFrame", () => {
  it("has no frame without a usable stop", () => {
    expect(miniMapFrame([])).toBeNull();
    expect(miniMapFrame([{ latitude: Number.NaN, longitude: 3 }])).toBeNull();
  });

  it("frames the stops inside the picture, west on the left and north on top", () => {
    const f = miniMapFrame([{ latitude: 36.2, longitude: 29.64 }, { latitude: 36.62, longitude: 29.12 }])!;
    const [kas, fethiye] = f.points;
    expect(inside(kas) && inside(fethiye)).toBe(true);
    expect(fethiye.x).toBeLessThan(kas.x);
    expect(fethiye.y).toBeLessThan(kas.y);
  });

  it("keeps web's 36px padding on the tighter axis", () => {
    const { points } = miniMapFrame([{ latitude: 0, longitude: -10 }, { latitude: 0, longitude: 10 }])!;
    expect(points[0].x).toBeCloseTo(36, 6);
    expect(points[1].x).toBeCloseTo(MINI_W - 36, 6);
    expect(points[0].y).toBeCloseTo(MINI_H / 2, 6);
  });

  it("puts each stop where MapLibre's camera will draw it", () => {
    const stops = [{ latitude: 48.85, longitude: 2.35 }, { latitude: 45.76, longitude: 4.84 }, { latitude: 43.3, longitude: 5.37 }];
    const f = miniMapFrame(stops)!;
    const c = project(f.center[0], f.center[1], f.zoom);
    stops.forEach((s, i) => {
      const p = project(s.longitude, s.latitude, f.zoom);
      expect(MINI_W / 2 + (p.x - c.x)).toBeCloseTo(f.points[i].x, 4);
      expect(MINI_H / 2 + (p.y - c.y)).toBeCloseTo(f.points[i].y, 4);
    });
  });

  it("a half-size picture shows the same ground one zoom level out, points unchanged", () => {
    const stops = [{ latitude: 41.0, longitude: 28.97 }, { latitude: 39.93, longitude: 32.85 }];
    const full = miniMapFrame(stops)!;
    const half = miniMapFrame(stops, 0.5)!;
    expect(half.zoom).toBeCloseTo(full.zoom - 1, 9);
    expect(half.center).toEqual(full.center);
    expect(half.points).toEqual(full.points);
  });

  it("goes no closer than zoom 11", () => {
    const f = miniMapFrame([{ latitude: 51.5, longitude: -0.12 }, { latitude: 51.5001, longitude: -0.1201 }])!;
    expect(f.zoom).toBeCloseTo(11, 9);
    expect(miniMapFrame([{ latitude: 51.5, longitude: -0.12 }])!.points).toEqual([{ x: MINI_W / 2, y: MINI_H / 2 }]);
  });

  it("never asks for a zoom below 0", () => {
    const f = miniMapFrame([{ latitude: 70, longitude: -170 }, { latitude: -50, longitude: 0 }, { latitude: 60, longitude: 170 }], 0.5)!;
    expect(f.zoom).toBe(0);
  });

  it("takes the short way over the antimeridian, with the center back in [-180, 180)", () => {
    const f = miniMapFrame([{ latitude: -17.7, longitude: 178.1 }, { latitude: -13.8, longitude: -171.8 }])!;
    const [fiji, samoa] = f.points;
    expect(inside(fiji) && inside(samoa)).toBe(true);
    expect(samoa.x).toBeGreaterThan(fiji.x);
    expect(f.center[0]).toBeGreaterThanOrEqual(-180);
    expect(f.center[0]).toBeLessThan(180);
    expect(Math.abs(f.center[0])).toBeGreaterThan(170);
  });
});
