import { Directory, File, Paths } from "expo-file-system";
import { API_BASE_URL } from "@/api/config";
import { createPlaceIndex, decodeCitiesBin, type PlaceIndex } from "@/lib/placesCore.generated";

/**
 * The town list for trip names, worked out on the phone (B3).
 *
 * The only request Vault album makes outside the e2ee file calls: GET
 * /api/places/cities.bin, which takes no parameters and no session, so it
 * says nothing about the photos. Coordinates never leave the phone; the
 * lookup runs here against this list.
 *
 * The list is public data, so it is kept in the app's ordinary cache
 * (`places/cities-<etag>.bin`), NOT in the Vault cache that lock() wipes, and
 * reused on later opens. At most once a day, after the cached list is in use,
 * the phone asks whether it changed (`If-None-Match` with the stored ETag; a
 * 304 costs no download) and swaps in a new list when it did.
 */
const FILE_RE = /^cities-[A-Za-z0-9]{1,64}\.bin$/;
/** `<checked at ms>\n<raw ETag>`: when the cached list was last confirmed. */
const META_NAME = "cities.meta";
export const PLACES_REFRESH_MS = 24 * 60 * 60 * 1000;

export const CITIES_BIN_PATH = "/api/places/cities.bin";

function placesDir(): Directory {
  return new Directory(`${Paths.cache.uri.replace(/\/$/, "")}/places`);
}

function cachedFiles(dir: Directory): File[] {
  if (!dir.exists) return [];
  return dir.list().filter((e): e is File => e instanceof File && FILE_RE.test(e.name));
}

async function fromCache(dir: Directory): Promise<PlaceIndex | null> {
  for (const f of cachedFiles(dir)) {
    try {
      return createPlaceIndex(decodeCitiesBin(await f.bytes()));
    } catch {
      // A torn or foreign file: drop it and fetch a good one.
      try { f.delete(); } catch { /* best effort */ }
    }
  }
  return null;
}

interface Meta { checkedAt: number; etag: string }

async function readMeta(dir: Directory): Promise<Meta | null> {
  try {
    const f = new File(dir, META_NAME);
    if (!f.exists) return null;
    const text = String.fromCharCode(...(await f.bytes()));
    const nl = text.indexOf("\n");
    const checkedAt = Number(text.slice(0, nl < 0 ? undefined : nl));
    if (!Number.isFinite(checkedAt)) return null;
    return { checkedAt, etag: nl < 0 ? "" : text.slice(nl + 1) };
  } catch {
    return null;
  }
}

function writeMeta(dir: Directory, etag: string): void {
  try {
    if (!dir.exists) dir.create({ intermediates: true });
    const f = new File(dir, META_NAME);
    f.create({ overwrite: true });
    // ETags are ASCII; anything else is dropped rather than mangled.
    f.write(`${Date.now()}\n${/^[\x20-\x7e]{0,200}$/.test(etag) ? etag : ""}`);
  } catch {
    // Without it the next launch checks again: harmless.
  }
}

/** Keep `bytes` as the cached list (replacing any other) and record the ETag. */
function keep(dir: Directory, bytes: Uint8Array, rawEtag: string): void {
  const etag = rawEtag.replace(/[^A-Za-z0-9]/g, "").slice(0, 64) || "0";
  try {
    for (const old of cachedFiles(dir)) old.delete();
    if (!dir.exists) dir.create({ intermediates: true });
    const f = new File(dir, `cities-${etag}.bin`);
    f.create({ overwrite: true });
    f.write(bytes);
  } catch {
    // The index works from memory; the next launch simply fetches again.
  }
  writeMeta(dir, rawEtag);
}

async function fromNetwork(dir: Directory): Promise<PlaceIndex> {
  const res = await fetch(`${API_BASE_URL}${CITIES_BIN_PATH}`, { method: "GET", credentials: "omit" });
  if (!res.ok) throw new Error(`cities.bin: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const idx = createPlaceIndex(decodeCitiesBin(bytes));
  keep(dir, bytes, res.headers.get("ETag") ?? "");
  return idx;
}

/** The daily check: a 304 only stamps the time; a new list replaces the cached one and the memo. */
async function refresh(dir: Directory, meta: Meta | null): Promise<void> {
  const init: RequestInit = { method: "GET", credentials: "omit" };
  if (meta?.etag) init.headers = { "If-None-Match": meta.etag };
  const res = await fetch(`${API_BASE_URL}${CITIES_BIN_PATH}`, init);
  if (res.status === 304) {
    writeMeta(dir, meta?.etag ?? "");
    return;
  }
  if (!res.ok) return;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const idx = createPlaceIndex(decodeCitiesBin(bytes));
  keep(dir, bytes, res.headers.get("ETag") ?? "");
  memo = Promise.resolve(idx);
}

let memo: Promise<PlaceIndex> | null = null;
let checking: Promise<void> | null = null;

/**
 * Memoised for the app's life; a failure clears the memo so the next call
 * tries again. A cached list is used at once; if it was last confirmed more
 * than a day ago, a conditional request runs in the background.
 */
export function loadPlaceIndex(): Promise<PlaceIndex> {
  if (!memo) {
    memo = (async () => {
      const dir = placesDir();
      const cached = await fromCache(dir);
      if (!cached) return fromNetwork(dir);
      const meta = await readMeta(dir);
      if (!checking && (!meta || Date.now() - meta.checkedAt >= PLACES_REFRESH_MS)) {
        checking = refresh(dir, meta)
          .catch(() => {
            // Offline or a bad answer: keep the cached list, ask again next launch.
          })
          .finally(() => {
            checking = null;
          });
      }
      return cached;
    })();
    memo.catch(() => {
      memo = null;
    });
  }
  return memo;
}

/** Tests only: resolves once a background check started by loadPlaceIndex is done. */
export function __placesCheckDone(): Promise<void> {
  return checking ?? Promise.resolve();
}

/** Tests only. */
export function __resetPlaceIndex(): void {
  memo = null;
}
