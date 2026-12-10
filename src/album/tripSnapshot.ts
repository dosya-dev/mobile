// Still pictures of trip maps for the Places cards. A 2-up grid can't hold a
// live GL map per card, so each card gets a picture from MapLibre's offscreen
// snapshotter (StaticMapImageManager: MapSnapshotter on Android,
// MLNMapSnapshotter on iOS) and draws the route over it (TripMiniMap.tsx).
// The camera and the stops' positions come from miniMapFrame, so the overlay
// lines up with the picture without asking the native side anything back.
//
// Mirrors web's trip-snapshot.ts: jobs run one at a time, results are kept for
// the session keyed by theme and stops (a bounded cache here, since phones are
// tighter on memory), and a failed job is forgotten so a later card can retry.
import { StaticMapImageManager } from "@maplibre/maplibre-react-native";
import { hasBasemap } from "@/map/api";
import { buildMapStyleNoLabels } from "@/map/mapStyle";
import { miniMapFrame, MINI_H, MINI_W, type LatLng } from "./miniMapFrame";

/**
 * The picture renders at half the drawing's size, same ground: the corner box
 * is ~65pt wide on a phone, so a 320×240pt picture would be shrunk ~5× and its
 * roads and coastlines would turn to hairlines. 160×120pt at the screen's
 * density is still sharper than the box needs.
 */
export const SNAP_SCALE = 0.5;
/** Android's snapshotter never rejects on a failed style or tile load; it only logs. */
export const SNAP_TIMEOUT_MS = 15_000;
/** Base64 PNGs of ~50-150 KB each; enough for a long Places grid. */
export const MAX_SNAPSHOTS = 48;
const BASEMAP_TTL_MS = 5 * 60_000;

export interface TripSnapshot {
  /** A data: URI of the PNG picture. */
  uri: string;
  /** Each stop's position in MINI_W × MINI_H units, in stop order. */
  points: { x: number; y: number }[];
}

const cache = new Map<string, Promise<TripSnapshot>>();
const done = new Map<string, TripSnapshot>();
let queue: Promise<unknown> = Promise.resolve();
let basemap: { at: number; ok: Promise<boolean> } | null = null;

export function snapshotKey(stops: readonly LatLng[], dark: boolean): string {
  return `${dark ? "d" : "l"}|${stops.map((s) => `${s.latitude},${s.longitude}`).join(";")}`;
}

/** The picture if it is already made, so a card scrolled back into view draws it at once. */
export function peekTripSnapshot(key: string): TripSnapshot | undefined {
  return done.get(key);
}

/** Forget everything. For the tests. */
export function resetTripSnapshots(): void {
  cache.clear();
  done.clear();
  queue = Promise.resolve();
  basemap = null;
}

function basemapReady(): Promise<boolean> {
  if (!basemap || Date.now() - basemap.at > BASEMAP_TTL_MS) basemap = { at: Date.now(), ok: hasBasemap() };
  return basemap.ok;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("snapshot timed out")), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e: unknown) => { clearTimeout(timer); reject(e); },
    );
  });
}

async function render(stops: readonly LatLng[], dark: boolean): Promise<TripSnapshot> {
  const frame = miniMapFrame(stops, SNAP_SCALE);
  if (!frame || frame.points.length < 2) throw new Error("not a route");
  // No tiles: a picture of a flat background is the "broken box" we never show.
  if (!(await basemapReady())) throw new Error("no basemap");
  const uri = await withTimeout(
    StaticMapImageManager.createImage({
      center: frame.center,
      zoom: frame.zoom,
      width: Math.round(MINI_W * SNAP_SCALE),
      height: Math.round(MINI_H * SNAP_SCALE),
      mapStyle: buildMapStyleNoLabels(dark, true),
      output: "base64",
      logo: false,
    }),
    SNAP_TIMEOUT_MS,
  );
  if (typeof uri !== "string" || uri.length === 0) throw new Error("snapshot failed");
  return { uri: uri.startsWith("data:") ? uri : `data:image/png;base64,${uri}`, points: frame.points };
}

/** The trip's map picture, made once per theme and set of stops. */
export function tripSnapshot(stops: readonly LatLng[], dark: boolean): Promise<TripSnapshot> {
  const key = snapshotKey(stops, dark);
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes to the back of the eviction line.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  // One job at a time: each snapshot is a whole offscreen GL render.
  const job = queue.then(() => render(stops, dark));
  queue = job.catch(() => {});
  cache.set(key, job);
  job.then(
    (snap) => { if (cache.get(key) === job) done.set(key, snap); },
    () => { if (cache.get(key) === job) cache.delete(key); },
  );
  while (cache.size > MAX_SNAPSHOTS) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
    done.delete(oldest);
  }
  return job;
}
