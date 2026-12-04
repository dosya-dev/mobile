import type { MapPin } from "./api";
import { placeKey } from "./placeKey";
import type { Place } from "./places";

export interface MapListSection {
  /** "folders", "undated", the day as YYYY-MM-DD, "place:<name>" or "unplaced". */
  key: string;
  /** The day as a local Date, for the heading; null for folders / undated / places. */
  day: Date | null;
  /**
   * When grouped by place: the city (or region, or country) to show, and the
   * country to add after it when it is not the phone's own. "unknown" for the
   * photos the geocoder had no name for.
   */
  place?: { name: string; country: string | null } | "unknown";
  data: MapPin[];
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/** YYYY-MM-DD for when a pin's photo was taken (EXIF), else uploaded; null when neither is known. */
export function pinDay(pin: MapPin): string | null {
  const m = pin.captured_at ? ISO_DAY.exec(pin.captured_at) : null;
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (pin.created_at != null && Number.isFinite(pin.created_at)) {
    const d = new Date(pin.created_at * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  return null;
}

/**
 * The located items as list sections, the map's non-visual alternative,
 * grouped by the day photos were taken, newest first. This is the fallback:
 * the pins carry no place names, and mapPlaceSections below groups by city
 * once the phone's geocoder has named them (src/map/places.ts). Folders, which have no capture day, come first; anything without a
 * date comes last. Names sort within a day.
 */
export function mapListSections(pins: readonly MapPin[]): MapListSection[] {
  const folders: MapPin[] = [];
  const undated: MapPin[] = [];
  const byDay = new Map<string, MapPin[]>();
  for (const pin of pins) {
    if (pin.kind === "folder") {
      folders.push(pin);
      continue;
    }
    const day = pinDay(pin);
    if (!day) {
      undated.push(pin);
      continue;
    }
    const list = byDay.get(day);
    if (list) list.push(pin);
    else byDay.set(day, [pin]);
  }
  const byName = (a: MapPin, b: MapPin) => (a.name ?? "").localeCompare(b.name ?? "");
  const out: MapListSection[] = [];
  if (folders.length) out.push({ key: "folders", day: null, data: folders.sort(byName) });
  for (const key of [...byDay.keys()].sort().reverse()) {
    const [y, mo, d] = key.split("-").map(Number);
    out.push({ key, day: new Date(y, mo - 1, d), data: (byDay.get(key) ?? []).sort(byName) });
  }
  if (undated.length) out.push({ key: "undated", day: null, data: undated.sort(byName) });
  return out;
}

/** Newest day first, then name: the order inside a place. */
function byDayThenName(a: MapPin, b: MapPin): number {
  const da = pinDay(a) ?? "";
  const db = pinDay(b) ?? "";
  if (da !== db) return da < db ? 1 : -1;
  return (a.name ?? "").localeCompare(b.name ?? "");
}

/**
 * The located items grouped by place: folders first, then one section per
 * city (the region or country when the geocoder knows no city), the place
 * with the newest photo first, and photos with no place name last. The
 * country is added to a place outside `homeRegion` (the phone's region, an
 * ISO 3166 code), so "Paris" at home reads "Paris, France" abroad.
 */
export function mapPlaceSections(
  pins: readonly MapPin[],
  places: ReadonlyMap<string, Place | null>,
  homeRegion: string | null,
): MapListSection[] {
  const folders: MapPin[] = [];
  const unplaced: MapPin[] = [];
  const groups = new Map<string, { name: string; country: string | null; data: MapPin[] }>();
  const home = homeRegion?.toUpperCase() ?? null;
  for (const pin of pins) {
    if (pin.kind === "folder") {
      folders.push(pin);
      continue;
    }
    const place = places.get(placeKey(pin.latitude, pin.longitude)) ?? null;
    const name = place ? place.city ?? place.region ?? place.country : null;
    if (!place || !name) {
      unplaced.push(pin);
      continue;
    }
    const foreign = !!place.country && name !== place.country && (!home || place.isoCountryCode !== home);
    const country = foreign ? place.country : null;
    const key = `${name}|${place.isoCountryCode ?? ""}`;
    const group = groups.get(key);
    if (group) group.data.push(pin);
    else groups.set(key, { name, country, data: [pin] });
  }
  const byName = (a: MapPin, b: MapPin) => (a.name ?? "").localeCompare(b.name ?? "");
  const newest = (data: MapPin[]) => data.reduce((max, p) => {
    const d = pinDay(p) ?? "";
    return d > max ? d : max;
  }, "");
  const out: MapListSection[] = [];
  if (folders.length) out.push({ key: "folders", day: null, data: folders.sort(byName) });
  const sorted = [...groups.entries()]
    .map(([key, g]) => ({ key, g, newest: newest(g.data) }))
    .sort((a, b) => (a.newest !== b.newest ? (a.newest < b.newest ? 1 : -1) : a.g.name.localeCompare(b.g.name)));
  for (const { key, g } of sorted) {
    out.push({ key: `place:${key}`, day: null, place: { name: g.name, country: g.country }, data: g.data.sort(byDayThenName) });
  }
  if (unplaced.length) out.push({ key: "unplaced", day: null, place: "unknown", data: unplaced.sort(byDayThenName) });
  return out;
}
