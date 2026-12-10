// Framing for the Places cards' corner map: where the camera goes and where
// each stop lands in the picture. Pure Web Mercator maths, so the route drawn
// over the still picture lines up with the map in it without asking the
// native snapshotter where anything is. Same framing as web's hidden snapshot
// map (apps/web/src/components/album/trip-snapshot.ts): fit the stops with
// 36px padding in a 320×240 picture, no closer than zoom 11.

export type LatLng = { latitude: number; longitude: number };

/** The drawing's size; the corner box scales it (same as web's snapshot). */
export const MINI_W = 320;
export const MINI_H = 240;
const PADDING = 36;
const MAX_ZOOM = 11;
/** MapLibre's world is 512 px wide at zoom 0 (native and GL JS alike). */
const TILE = 512;
const MAX_LAT = 85.0511;

const mercX = (lng: number) => (lng + 180) / 360;
const mercY = (lat: number) => {
  const r = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
};
const lngOf = (x: number) => x * 360 - 180;
const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

export interface MiniMapFrame {
  /** The camera for the rendered picture (MINI_W × MINI_H times `scale`): [lng, lat] and zoom. */
  center: [number, number];
  zoom: number;
  /** Each stop's place in the MINI_W × MINI_H picture, in stop order. */
  points: { x: number; y: number }[];
}

/**
 * The camera and stop positions for a MINI_W × MINI_H picture of the stops.
 * A route over the antimeridian takes the short way. Null with no usable stop.
 *
 * `scale` renders the picture at a fraction of MINI_W × MINI_H showing the
 * same ground (zoom moves by log2(scale)); the points stay in MINI_W × MINI_H
 * units so the overlay's viewBox never changes.
 */
export function miniMapFrame(stops: readonly LatLng[], scale = 1): MiniMapFrame | null {
  const valid = stops.filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude));
  if (valid.length === 0) return null;
  let prev = valid[0].longitude;
  const world = valid.map((s) => {
    let lng = s.longitude;
    while (lng - prev > 180) lng -= 360;
    while (lng - prev < -180) lng += 360;
    prev = lng;
    return { x: mercX(lng), y: mercY(s.latitude) };
  });
  const xs = world.map((p) => p.x);
  const ys = world.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const fit = Math.min((MINI_W - 2 * PADDING) / (maxX - minX || 1e-12), (MINI_H - 2 * PADDING) / (maxY - minY || 1e-12));
  // World px per unit of mercator space, in MINI_W × MINI_H units.
  let px = Math.min(fit, TILE * 2 ** MAX_ZOOM);
  // The rendered picture can't go below zoom 0: a whole-world trip shows the world.
  let zoom = Math.log2((px * scale) / TILE);
  if (zoom < 0) {
    zoom = 0;
    px = TILE / scale;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const lng = ((((lngOf(cx) + 180) % 360) + 360) % 360) - 180;
  return {
    center: [lng, latOf(cy)],
    zoom,
    points: world.map((p) => ({ x: MINI_W / 2 + (p.x - cx) * px, y: MINI_H / 2 + (p.y - cy) * px })),
  };
}
