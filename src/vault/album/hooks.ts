import { useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { create } from "zustand";
import { Directory, File } from "expo-file-system";
import { useAuthStore } from "@/auth/authStore";
import { deviceTrips, type DeviceTrip } from "@/lib/placesCore.generated";
import { vaultCacheDir } from "../cache";
import { downloadForAlbum, useVault, vaultAlbumOps } from "../store";
import { isIndexableImage, type AlbumOp, type PhotoIndexEntry, type VaultAlbum, type VaultAlbumLayout } from "./format.generated";
import { createVaultAlbumStore, type VaultAlbumStore, type VaultFileOps } from "./store.generated";
import { createDeviceGate, indexUploadedPhoto, runBackfill, MOBILE_BACKFILL_LIMIT } from "./backfill";
import { loadPlaceIndex } from "./places";
import { setVaultAlbumUploadHandler } from "./uploadHook";

/**
 * The Vault album (B3) for the screens: react-query hooks over the shared
 * store, keyed `['vault-album', spaceId, ...]`.
 *
 * Everything decrypted stays in memory or in the Vault cache directory that
 * lock() wipes: thumbnails are written to `<vault cache>/album-thumbs/` and
 * shown by file uri. On a lock or a Space switch the cached store is dropped,
 * a running backfill is aborted, and `useVaultAlbumSession` removes every
 * `vault-album` query, so no title or date outlives the session in memory.
 */

export const VAULT_ALBUM_KEY = "vault-album";
export const vaultAlbumKey = (spaceId: string, ...rest: unknown[]): QueryKey => [VAULT_ALBUM_KEY, spaceId, ...rest];

interface AlbumContext { spaceId: string; ops: VaultFileOps; store: VaultAlbumStore }
let context: AlbumContext | null = null;

/** The ops and store for `spaceId` when it is the open Space of an unlocked Vault, else null. */
export function vaultAlbumContext(spaceId: string): AlbumContext | null {
  const st = useVault.getState();
  if (st.status !== "unlocked" || st.activeSpaceId !== spaceId) return null;
  if (context?.spaceId === spaceId) return context;
  const ops = vaultAlbumOps(useAuthStore.getState().user?.id ?? "");
  if (!ops) return null;
  context = {
    spaceId,
    ops,
    store: createVaultAlbumStore(ops, { now: () => Date.now(), newId: () => crypto.randomUUID() }),
  };
  return context;
}

function requireContext(spaceId: string): AlbumContext {
  const c = vaultAlbumContext(spaceId);
  if (!c) throw new Error("vault: Space not open");
  return c;
}

// ── backfill state ──

export interface BackfillState {
  spaceId: string | null;
  running: boolean;
  done: number;
  total: number;
  paused: "wifi" | null;
}
const IDLE: BackfillState = { spaceId: null, running: false, done: 0, total: 0, paused: null };
export const useVaultBackfillState = create<BackfillState>(() => IDLE);

let backfill: { spaceId: string; abort: AbortController } | null = null;
/** Spaces whose backfill already ran since the Space was opened (one run per open). */
const backfilled = new Set<string>();

function endSession(): void {
  context = null;
  backfill?.abort.abort();
  backfill = null;
  useVaultBackfillState.setState(IDLE);
}

useVault.subscribe((s, prev) => {
  if (s.status !== prev.status || s.activeSpaceId !== prev.activeSpaceId) {
    endSession();
    // Reopening a Space (or unlocking again) is a new open: the backfill may
    // run once more, which also resumes one a switch cut short.
    backfilled.clear();
  }
});

/** Tests only. */
export function __resetVaultAlbumHooks(): void {
  endSession();
  backfilled.clear();
}

const notThumb = (spaceId: string) => (q: { queryKey: QueryKey }) =>
  q.queryKey[0] === VAULT_ALBUM_KEY && q.queryKey[1] === spaceId && q.queryKey[2] !== "thumb";

function startBackfill(spaceId: string, qc: QueryClient): void {
  if (backfilled.has(spaceId) || backfill) return;
  const c = vaultAlbumContext(spaceId);
  if (!c || !c.ops.canWrite()) return;
  backfilled.add(spaceId);
  const abort = new AbortController();
  backfill = { spaceId, abort };
  const gate = createDeviceGate();
  const set = (p: Partial<BackfillState>) => {
    if (backfill?.abort === abort) useVaultBackfillState.setState(p);
  };
  set({ spaceId, running: true, done: 0, total: 0, paused: null });
  void runBackfill(c.store, c.ops, {
    limit: MOBILE_BACKFILL_LIMIT,
    signal: abort.signal,
    gate,
    fetchFile: (f) => downloadForAlbum(spaceId, f.folderId, f.fileId, f.name, f.ref),
    onProgress: (done, total) => {
      set({ done, total });
      // New entries land every 50: let the grid catch up.
      if (done > 0 && done % 50 === 0) void qc.invalidateQueries({ predicate: notThumb(spaceId) });
    },
    onPause: (paused) => set({ paused }),
  })
    .catch(() => {
      // The next open tries again.
      backfilled.delete(spaceId);
    })
    .finally(() => {
      gate.dispose();
      if (backfill?.abort === abort) {
        backfill = null;
        useVaultBackfillState.setState(IDLE);
        void qc.invalidateQueries({ predicate: notThumb(spaceId) });
      }
    });
}

// ── thumbnails on disk (inside the Vault cache) ──

function safeSegment(raw: string): string {
  const s = raw.replace(/^\.+/, "").replace(/[^\w.-]/g, "_").slice(0, 160);
  return s.length > 0 ? s : "x";
}

export function vaultThumbPath(spaceId: string, name: string): { dir: string; path: string } {
  const dir = `${vaultCacheDir()}/album-thumbs/${safeSegment(spaceId)}`;
  return { dir, path: `${dir}/${safeSegment(name)}` };
}

// ── hooks ──

/** Mount once per album screen: drops every vault-album query on a lock or a Space switch. */
export function useVaultAlbumSession(): void {
  const qc = useQueryClient();
  useEffect(
    () =>
      useVault.subscribe((s, prev) => {
        if (s.status !== prev.status || s.activeSpaceId !== prev.activeSpaceId) qc.removeQueries({ queryKey: [VAULT_ALBUM_KEY] });
      }),
    [qc],
  );
}

/** True when `spaceId` is the open Space of an unlocked Vault (re-renders on lock and switch). */
export function useVaultAlbumReady(spaceId: string): boolean {
  return useVault((s) => s.status === "unlocked" && s.activeSpaceId === spaceId);
}

/** Whether this member may change albums here (false under a legacy, unconfirmed key). */
export function useVaultCanWrite(spaceId: string): boolean {
  const ready = useVaultAlbumReady(spaceId);
  return ready && (vaultAlbumContext(spaceId)?.ops.canWrite() ?? false);
}

/**
 * The album queries take the screen's `enabled` (Album in Vault on for this
 * Space): with it off they never run, so not one album file is listed or
 * downloaded for a Space that does not have the feature.
 */
export function useVaultIndex(spaceId: string, enabled = true) {
  const ready = useVaultAlbumReady(spaceId);
  return useQuery({
    queryKey: vaultAlbumKey(spaceId, "index"),
    queryFn: () => requireContext(spaceId).store.readIndex(),
    enabled: ready && enabled,
  });
}

export function useVaultAlbums(spaceId: string, enabled = true) {
  const ready = useVaultAlbumReady(spaceId);
  return useQuery({
    queryKey: vaultAlbumKey(spaceId, "albums"),
    queryFn: () => requireContext(spaceId).store.listAlbums(),
    enabled: ready && enabled,
  });
}

export function useVaultAlbum(spaceId: string, albumId: string, enabled = true) {
  const ready = useVaultAlbumReady(spaceId);
  return useQuery({
    queryKey: vaultAlbumKey(spaceId, "album", albumId),
    queryFn: () => requireContext(spaceId).store.getAlbum(albumId),
    enabled: ready && enabled && albumId.length > 0,
  });
}

/** A thumbnail as a file uri in the Vault cache, or null when it has none (placeholder). */
export function useVaultThumbUri(spaceId: string, name: string | null) {
  const ready = useVaultAlbumReady(spaceId);
  return useQuery({
    queryKey: vaultAlbumKey(spaceId, "thumb", name),
    enabled: ready && !!name,
    staleTime: Infinity,
    queryFn: async () => {
      const { dir, path } = vaultThumbPath(spaceId, name!);
      const file = new File(path);
      if (file.exists && file.size > 0) return file.uri;
      const bytes = await requireContext(spaceId).store.readThumb(name!);
      if (!bytes || useVault.getState().activeSpaceId !== spaceId) return null;
      const d = new Directory(dir);
      if (!d.exists) d.create({ intermediates: true });
      file.create({ overwrite: true });
      file.write(bytes);
      return file.uri;
    },
  });
}

/** Trips worked out on the phone from the entries that carry coordinates. */
export function useVaultTrips(entries: PhotoIndexEntry[] | undefined): { trips: DeviceTrip[]; loading: boolean } {
  const items = useMemo(
    () => (entries ?? []).filter((e) => e.lat !== undefined && e.lng !== undefined).map((e) => ({ id: e.fileId, taken_at: e.taken_at, lat: e.lat!, lng: e.lng! })),
    [entries],
  );
  const places = useQuery({ queryKey: ["places-index"], queryFn: loadPlaceIndex, enabled: items.length > 0, staleTime: Infinity, gcTime: Infinity, retry: 1 });
  const trips = useMemo(() => (places.data && items.length > 0 ? deviceTrips(items, places.data) : []), [places.data, items]);
  return { trips, loading: items.length > 0 && places.isLoading };
}

export function useVaultAlbumMutations(spaceId: string) {
  const qc = useQueryClient();
  const settle = () => qc.invalidateQueries({ predicate: notThumb(spaceId) });
  const create = useMutation({
    mutationFn: (i: { title: string; layout: VaultAlbumLayout; items?: string[] }) => requireContext(spaceId).store.createAlbum(i),
    onSuccess: settle,
  });
  const mutate = useMutation({
    mutationFn: ({ albumId, op }: { albumId: string; op: AlbumOp }) => requireContext(spaceId).store.mutateAlbum(albumId, op),
    onSuccess: (album: VaultAlbum) => {
      qc.setQueryData(vaultAlbumKey(spaceId, "album", album.id), album);
      return settle();
    },
  });
  const remove = useMutation({
    mutationFn: (albumId: string) => requireContext(spaceId).store.deleteAlbum(albumId),
    onSuccess: settle,
  });
  return { create, mutate, remove };
}

/** Start the once-per-open backfill while Album in Vault is on; returns its progress for this Space. */
export function useVaultBackfill(spaceId: string, enabled: boolean): BackfillState {
  const qc = useQueryClient();
  const ready = useVaultAlbumReady(spaceId);
  useEffect(() => {
    if (enabled && ready) startBackfill(spaceId, qc);
  }, [enabled, ready, spaceId, qc]);
  const state = useVaultBackfillState();
  return state.spaceId === spaceId ? state : IDLE;
}

/**
 * While Album in Vault is on for the open Space, index each photo the person
 * uploads. The picker's copy is copied into the Vault cache synchronously
 * (the screen deletes the original the moment the upload resolves), then
 * thumbnailed and indexed in the background, one at a time; the copy is
 * deleted afterwards.
 */
export function useVaultAlbumUploads(spaceId: string, enabled: boolean): void {
  const qc = useQueryClient();
  const ready = useVaultAlbumReady(spaceId);
  useEffect(() => {
    if (!enabled || !ready) return;
    let chain: Promise<unknown> = Promise.resolve();
    return setVaultAlbumUploadHandler(spaceId, (u) => {
      if (!isIndexableImage(u.name)) return;
      const c = vaultAlbumContext(spaceId);
      if (!c || !c.ops.canWrite()) return;
      const dir = new Directory(`${vaultCacheDir()}/album-upload`);
      if (!dir.exists) dir.create({ intermediates: true });
      const copy = new File(dir, `${safeSegment(u.fileId)}-${safeSegment(u.name)}`);
      if (copy.exists) copy.delete();
      new File(u.fileUri).copy(copy);
      chain = chain
        .then(() => indexUploadedPhoto(c.store, c.ops, { fileId: u.fileId, folderId: u.folderId, name: u.name, uri: copy.uri }))
        .catch(() => false)
        .finally(() => {
          try { if (copy.exists) copy.delete(); } catch { /* lock() wipes it */ }
          void qc.invalidateQueries({ predicate: notThumb(spaceId) });
        });
    });
  }, [enabled, ready, spaceId, qc]);
}
