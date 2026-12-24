import { AppState, type AppStateStatus } from "react-native";
import * as Network from "expo-network";
import { File } from "expo-file-system";
import { isIndexableImage, type PhotoIndexEntry } from "./format.generated";
import type { PhotoMeta } from "./exif.generated";
import { planBackfill, walkSpaceTree, type TreeFile, type VaultAlbumStore, type VaultFileOps } from "./store.generated";
import { makeThumb as defaultMakeThumb } from "./thumbs";

/** Mobile limits (plan): 200 photos per session, written 50 at a time. */
export const MOBILE_BACKFILL_LIMIT = 200;
export const BACKFILL_BATCH = 50;

/** Why the backfill waits: on mobile data (shown to the person), or the app is not in front (not shown). */
export type BackfillHold = "wifi" | "background";

/** When the phone may prepare photos: on Wi-Fi and with the app in front. */
export interface BackfillGate {
  held(): BackfillHold | null;
  subscribe(fn: () => void): () => void;
}

/**
 * The real gate: expo-network for Wi-Fi, AppState for the foreground. An
 * unknown network counts as "not yet", so nothing runs on mobile data while
 * the first answer is on its way.
 */
export function createDeviceGate(): BackfillGate & { dispose(): void } {
  let onWifi = false;
  // Created from a screen the person is looking at: only an explicit
  // background/inactive state counts as "not in front" ("unknown" at a cold
  // start is the foreground still settling).
  let active = AppState.currentState !== "background" && AppState.currentState !== "inactive";
  const listeners = new Set<() => void>();
  const emit = () => { for (const fn of [...listeners]) fn(); };
  const fromNet = (n: { type?: Network.NetworkStateType | string; isConnected?: boolean } | null | undefined) =>
    n?.isConnected !== false && (n?.type === Network.NetworkStateType.WIFI || n?.type === Network.NetworkStateType.ETHERNET);
  Network.getNetworkStateAsync()
    .then((n) => { onWifi = fromNet(n); emit(); })
    .catch(() => {});
  const netSub = Network.addNetworkStateListener((e) => { onWifi = fromNet(e); emit(); });
  const appSub = AppState.addEventListener("change", (s: AppStateStatus) => { active = s === "active"; emit(); });
  return {
    held: () => (!active ? "background" : !onWifi ? "wifi" : null),
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    dispose() {
      netSub.remove();
      appSub.remove();
      listeners.clear();
    },
  };
}

export type MakeThumb = (fileUri: string) => Promise<{ meta: PhotoMeta; thumb: { bytes: Uint8Array; ext: "webp" } | null }>;

export interface BackfillOptions {
  /** At most this many photos this session (mobile: 200). */
  limit?: number;
  batch?: number;
  signal: AbortSignal;
  gate: BackfillGate;
  /** Decrypt one file into the Vault cache; its uri, or null when it could not be fetched (retried next session). */
  fetchFile(f: TreeFile): Promise<string | null>;
  onProgress?(done: number, total: number): void;
  /** 'wifi' while waiting for Wi-Fi; null otherwise (a background pause is not shown). */
  onPause?(paused: "wifi" | null): void;
  makeThumb?: MakeThumb;
  /** Delete a plaintext copy as soon as its thumbnail is made. */
  discard?(uri: string): void;
}

function discardFile(uri: string): void {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // lock() wipes the Vault cache anyway.
  }
}

/** Resolves once the gate opens (or the signal aborts), reporting a Wi-Fi wait while it lasts. */
function waitForGate(gate: BackfillGate, signal: AbortSignal, onPause?: (p: "wifi" | null) => void): Promise<void> {
  if (signal.aborted || gate.held() === null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let last: "wifi" | null = null;
    const report = () => {
      const p = gate.held() === "wifi" ? "wifi" : null;
      if (p !== last) { last = p; onPause?.(p); }
    };
    const done = () => {
      unsub();
      signal.removeEventListener("abort", done);
      if (last !== null) onPause?.(null);
      resolve();
    };
    const unsub = gate.subscribe(() => {
      if (gate.held() === null) done();
      else report();
    });
    signal.addEventListener("abort", done);
    report();
  });
}

/** The index entry for one file: EXIF time when there is one, else the upload time. */
export function indexEntryFor(f: Pick<TreeFile, "fileId" | "folderId" | "ref" | "timestamp">, meta: PhotoMeta, thumb: string | null): PhotoIndexEntry {
  const e: PhotoIndexEntry = {
    fileId: f.fileId,
    folderId: f.folderId,
    ref: f.ref,
    at: f.timestamp,
    taken_at: meta.takenAt ?? Math.floor(f.timestamp / 1000),
    w: meta.width ?? 0,
    h: meta.height ?? 0,
    kind: "image",
    thumb,
  };
  if (meta.lat !== null && meta.lng !== null) {
    e.lat = meta.lat;
    e.lng = meta.lng;
  }
  return e;
}

/**
 * Prepare the Space's photos for Photos and Albums (B3): walk the tree, prune
 * entries for files that are gone (only after a complete walk), then thumbnail
 * and index up to `limit` photos that have no entry, a changed `ref`, or a
 * missing thumbnail file, newest first.
 *
 * Mobile rules: it works only on Wi-Fi with the app in front and pauses
 * otherwise; each original is decrypted into the Vault cache (lock() wipes
 * it) and deleted as soon as its thumbnail exists. A member who cannot write
 * gets no call at all. Entries are written every `batch` photos, so an
 * interrupted run keeps most of its work.
 */
export async function runBackfill(store: VaultAlbumStore, ops: VaultFileOps, opts: BackfillOptions): Promise<{ indexed: number }> {
  if (!ops.canWrite()) return { indexed: 0 };
  const limit = opts.limit ?? MOBILE_BACKFILL_LIMIT;
  const batch = opts.batch ?? BACKFILL_BATCH;
  const make = opts.makeThumb ?? defaultMakeThumb;
  const discard = opts.discard ?? discardFile;
  const { signal, gate } = opts;

  await waitForGate(gate, signal, opts.onPause);
  if (signal.aborted) return { indexed: 0 };

  const walk = await walkSpaceTree(ops);
  if (signal.aborted) return { indexed: 0 };
  if (!walk.truncated) await store.pruneIndex(walk);
  const index = await store.readIndex();
  const thumbNames = await store.thumbNames(index);
  const plan = planBackfill(walk.files, index, limit, thumbNames);

  let done = 0;
  let indexed = 0;
  let pending: Prepared[] = [];
  const flush = async () => {
    if (pending.length === 0) return;
    const out = pending;
    pending = [];
    const entries = await commitPrepared(store, out);
    indexed += entries;
  };
  opts.onProgress?.(0, plan.length);

  for (const f of plan) {
    await waitForGate(gate, signal, opts.onPause);
    if (signal.aborted) break;
    const uri = await opts.fetchFile(f).catch(() => null);
    if (uri === null) {
      // Not fetched (offline, locked, gone): no entry, so the next session tries again.
      done += 1;
      opts.onProgress?.(done, plan.length);
      continue;
    }
    try {
      const made = await make(uri);
      pending.push({ f, meta: made.meta, thumb: made.thumb });
    } finally {
      discard(uri);
    }
    done += 1;
    opts.onProgress?.(done, plan.length);
    if (pending.length >= batch) await flush();
  }

  try {
    await flush();
  } catch (err) {
    // After an abort (Space switch, lock) the bound ops reject: that loses this batch, nothing else.
    if (!signal.aborted) throw err;
  }
  return { indexed };
}

/** One photo made ready: its EXIF and its thumbnail (null when the picture could not be decoded). */
interface Prepared {
  f: Pick<TreeFile, "fileId" | "folderId" | "ref" | "timestamp">;
  meta: PhotoMeta;
  thumb: { bytes: Uint8Array; ext: "webp" } | null;
}

/**
 * Packs the batch's thumbnails into the thumb shards (one write, not one per
 * photo), then indexes the batch. When the thumbnails could not be stored,
 * the photos that had one get no entry at all, so the next session makes them
 * again; only a photo that could not be decoded is indexed with `thumb: null`
 * (and so never retried forever). Returns how many entries were written.
 */
async function commitPrepared(store: VaultAlbumStore, batch: Prepared[]): Promise<number> {
  const withThumb = batch.filter((p) => p.thumb !== null);
  let refs = new Map<string, string>();
  let thumbsFailed = false;
  if (withThumb.length > 0) {
    try {
      refs = await store.putThumbs(withThumb.map((p) => ({ fileId: p.f.fileId, ref: p.f.ref, bytes: p.thumb!.bytes, ext: p.thumb!.ext })));
    } catch {
      thumbsFailed = true;
    }
  }
  const entries: PhotoIndexEntry[] = [];
  for (const p of batch) {
    if (p.thumb === null) {
      entries.push(indexEntryFor(p.f, p.meta, null));
      continue;
    }
    const ref = refs.get(p.f.fileId);
    if (thumbsFailed || !ref) continue;
    entries.push(indexEntryFor(p.f, p.meta, ref));
  }
  if (entries.length > 0) await store.addIndexEntries(entries);
  return entries.length;
}

/**
 * The upload hand-off: index one photo the person just uploaded, from the
 * plaintext copy we took before the screen deleted the picker's. Runs at
 * once, on any network: it adds one ~40 KB thumbnail, and the photo itself
 * was just sent anyway. Never throws.
 */
export async function indexUploadedPhoto(
  store: VaultAlbumStore,
  ops: VaultFileOps,
  u: { fileId: string; folderId: string; name: string; uri: string },
  deps: { makeThumb?: MakeThumb } = {},
): Promise<boolean> {
  try {
    if (!ops.canWrite() || !isIndexableImage(u.name)) return false;
    const listed = (await ops.list(u.folderId, { fresh: true })).find((e) => e.id === u.fileId && e.kind === "file");
    if (!listed) return false;
    const f = { fileId: u.fileId, folderId: u.folderId, ref: listed.contentRef.slice(0, 16), timestamp: listed.timestamp };
    const made = await (deps.makeThumb ?? defaultMakeThumb)(u.uri);
    // A thumbnail that could not be stored leaves the photo unindexed: the
    // backfill makes it again next session (thumb null is for undecodable photos only).
    return (await commitPrepared(store, [{ f, meta: made.meta, thumb: made.thumb }])) > 0;
  } catch {
    return false;
  }
}
