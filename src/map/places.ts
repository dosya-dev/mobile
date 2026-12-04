import * as FileSystem from "expo-file-system/legacy";
import { requireOptionalNativeModule } from "expo-modules-core";
export { placeKey } from "./placeKey";

/**
 * Place names for the Map list, so photos can be grouped by city instead of
 * by day.
 *
 * The names come from the phone's own geocoder (modules/dosya-geocoder:
 * CLGeocoder on iOS, android.location.Geocoder on Android). It names a
 * coordinate that is already saved inside a photo; it never reads where the
 * phone is, so no location permission is involved. expo-location was not used
 * because its Android reverseGeocodeAsync refuses to run without the location
 * permission, and the app never asks for one.
 *
 * Coordinates are rounded to a 0.01 degree grid (about 1 km), so a library of
 * thousands of photos taken in a few towns costs a few dozen lookups, and each
 * answer is cached in memory and in a small file, so the next open costs none.
 * Lookups run only when the list is opened, two at a time (the platform
 * geocoders throttle bursts). Any failure (offline, throttled, no geocoder in
 * this build) makes the whole resolve answer null, and the list keeps its
 * grouping by day; what was resolved so far stays cached for the next open.
 */

export interface Place {
  city: string | null;
  region: string | null;
  country: string | null;
  isoCountryCode: string | null;
}

interface NativeGeocoder {
  reverseGeocode(latitude: number, longitude: number, localeTag: string | null): Promise<Record<string, string>>;
}

let native: NativeGeocoder | null | undefined;
function geocoder(): NativeGeocoder | null {
  if (native === undefined) native = requireOptionalNativeModule<NativeGeocoder>("DosyaGeocoder");
  return native;
}

/** Whether this build can name places at all. */
export function geocoderAvailable(): boolean {
  return geocoder() != null;
}

export const PLACES_CACHE_FILE = `${FileSystem.cacheDirectory ?? ""}map-places.json`;
const CACHE_VERSION = 1;
/** Oldest answers are dropped past this; a few hundred kilobytes at most. */
export const MAX_CACHED_PLACES = 5000;
/** Lookups in flight at once. */
export const GEOCODE_CONCURRENCY = 2;

/** `${locale}|${key}` -> the place, or null for a cell with no place (the open sea). */
const memory = new Map<string, Place | null>();
let loaded: Promise<void> | null = null;

function loadCache(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await FileSystem.readAsStringAsync(PLACES_CACHE_FILE);
      const parsed = JSON.parse(raw) as { v?: number; entries?: Record<string, Place | null> } | null;
      if (parsed?.v !== CACHE_VERSION || !parsed.entries) return;
      for (const [k, v] of Object.entries(parsed.entries)) if (!memory.has(k)) memory.set(k, v);
    } catch {
      /* no file yet, or unreadable: start empty */
    }
  })();
  return loaded;
}

async function saveCache(): Promise<void> {
  try {
    const entries = [...memory.entries()].slice(-MAX_CACHED_PLACES);
    await FileSystem.writeAsStringAsync(
      PLACES_CACHE_FILE,
      JSON.stringify({ v: CACHE_VERSION, entries: Object.fromEntries(entries) }),
    );
  } catch {
    /* storage unavailable: the memory cache still serves this session */
  }
}

function toPlace(raw: Record<string, string> | null | undefined): Place | null {
  if (!raw) return null;
  const city = raw.city || raw.subregion || null;
  const place: Place = {
    city,
    region: raw.region || null,
    country: raw.country || null,
    isoCountryCode: raw.isoCountryCode ? raw.isoCountryCode.toUpperCase() : null,
  };
  return place.city || place.region || place.country ? place : null;
}

/**
 * The place for every grid key, in the given language, or null when any
 * lookup failed or this build has no geocoder. `isCancelled` stops starting
 * new lookups (the list was closed); a cancelled resolve also answers null.
 */
export async function resolvePlaces(
  keys: readonly string[],
  localeTag: string | null,
  isCancelled: () => boolean = () => false,
): Promise<Map<string, Place | null> | null> {
  const geo = geocoder();
  if (!geo) return null;
  await loadCache();
  const cacheKey = (k: string) => `${localeTag ?? ""}|${k}`;
  const todo = [...new Set(keys)].filter((k) => !memory.has(cacheKey(k)));
  let failed = false;
  let added = 0;
  let next = 0;
  const worker = async () => {
    while (!failed && !isCancelled() && next < todo.length) {
      const key = todo[next++];
      const [lat, lon] = key.split(",").map(Number);
      try {
        const place = toPlace(await geo.reverseGeocode(lat, lon, localeTag));
        memory.set(cacheKey(key), place);
        added++;
      } catch {
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(GEOCODE_CONCURRENCY, todo.length) }, worker));
  if (added) await saveCache();
  if (failed || isCancelled()) return null;
  const out = new Map<string, Place | null>();
  for (const k of keys) out.set(k, memory.get(cacheKey(k)) ?? null);
  return out;
}

/** Sign-out: place names say where someone's photos were taken. */
export async function clearPlacesCache(): Promise<void> {
  memory.clear();
  loaded = null;
  try {
    await FileSystem.deleteAsync(PLACES_CACHE_FILE, { idempotent: true });
  } catch {
    /* nothing to remove */
  }
}

/** Tests only. */
export function __resetPlacesForTests(): void {
  memory.clear();
  loaded = null;
  native = undefined;
}
