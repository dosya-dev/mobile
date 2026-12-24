import { useCallback, useEffect } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  dismissMemory, getMemories, getMemoryItems, getMemoryPrefs, hideFromMemories, localDateParam, setMemoriesOff, undismissMemory, unhideFromMemories,
  addAlbumItems, archivePhotos, createAlbum, getAlbum, getAlbumPlaces, getPlaceTrip, listAlbumCaptions, listAlbums, listPlaceTrips, putAlbumCaption, removeAlbumItems, setAlbumMembers, unarchivePhotos, updateAlbumLayout,
  createAlbumLink, deleteLinkComment, listAlbumLinks, listLinkComments, replyLinkComment, revokeAlbumLink, setVisitorBlocked, updateAlbumLink,
  type AlbumDetail, type AlbumLinkOptions, type AlbumMember,
} from "./api";
import { MAX_IDS_PER_REQUEST, inChunks } from "./chunk";

export const albumsKey = (ws: string | null) => ["albums", ws] as const;
export const albumKey = (ws: string | null, albumId: string) => ["albums", ws, albumId] as const;

/** Under ["albums", ws], so archiving (which drops photos from Places) marks trips stale too. */
export const placeTripsKey = (ws: string | null) => ["albums", ws, "places"] as const;
export const placeTripKey = (ws: string | null, tripId: string) => ["albums", ws, "places", tripId] as const;

export function usePlaceTrips(ws: string | null) {
  return useQuery({ queryKey: placeTripsKey(ws), enabled: !!ws, queryFn: () => listPlaceTrips(ws as string) });
}

export function usePlaceTrip(ws: string | null, tripId: string) {
  return useQuery({ queryKey: placeTripKey(ws, tripId), enabled: !!ws && !!tripId, queryFn: () => getPlaceTrip(ws as string, tripId) });
}

export const albumCaptionsKey = (ws: string | null, albumId: string) => ["albums", ws, albumId, "captions"] as const;
export const albumPlacesKey = (ws: string | null, albumId: string) => ["albums", ws, albumId, "places"] as const;

export function useAlbumCaptions(ws: string | null, albumId: string) {
  return useQuery({ queryKey: albumCaptionsKey(ws, albumId), enabled: !!ws && !!albumId, queryFn: () => listAlbumCaptions(ws as string, albumId) });
}

/** Pass null to hold the query off (only a Trip album needs its places). */
export function useAlbumPlaces(ws: string | null, albumId: string | null) {
  return useQuery({ queryKey: albumPlacesKey(ws, albumId ?? ""), enabled: !!ws && !!albumId, queryFn: () => getAlbumPlaces(ws as string, albumId as string) });
}

export function useSetAlbumCaption(ws: string | null, albumId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { day: string; caption: string }) => {
      if (!ws) throw new Error("no workspace");
      return putAlbumCaption(ws, albumId, v.day, v.caption);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["albums", ws, albumId] }),
  });
}

export function useAlbums(ws: string | null) {
  return useQuery({ queryKey: albumsKey(ws), enabled: !!ws, queryFn: () => listAlbums(ws as string) });
}

export function useAlbum(ws: string | null, albumId: string) {
  return useQuery({ queryKey: albumKey(ws, albumId), enabled: !!ws && !!albumId, queryFn: () => getAlbum(ws as string, albumId) });
}

/**
 * Read the album again each time a sheet over its screen opens, and hand the
 * answer to the screen's own entry, which the sheet is filled from. Asked
 * beside that query on purpose: when it fails, the list on the screen is still
 * good to start from, and the screen must not turn into an error behind the
 * sheet. Returns the same read for the sheet's own use: the members as the
 * server has them now.
 */
export function useRereadAlbum(ws: string | null, albumId: string, visible: boolean) {
  const qc = useQueryClient();
  const reread = useCallback(async () => {
    if (!ws) return undefined;
    const key = albumKey(ws, albumId);
    const seen = qc.getQueryState(key)?.dataUpdateCount;
    const fresh = await getAlbum(ws, albumId);
    // A save or a refetch that landed meanwhile is newer than this answer.
    if (fresh.album && qc.getQueryState(key)?.dataUpdateCount === seen) qc.setQueryData(key, fresh);
    return fresh.album ? fresh.members : undefined;
  }, [ws, albumId, qc]);
  useEffect(() => { if (visible) reread().catch(() => {}); }, [visible, reread]);
  return reread;
}

/**
 * Every album write can change an album list (counts, covers), the album's
 * own record and any library listing (album items, Photos, Archive are all
 * library queries), so each one marks all three stale.
 */
function useInvalidateAlbum(ws: string | null) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["albums", ws] }),
      qc.invalidateQueries({ queryKey: ["library", ws] }),
    ]);
}

export function useAlbumMutations(ws: string | null) {
  const qc = useQueryClient();
  const invalidate = useInvalidateAlbum(ws);
  const w = () => {
    if (!ws) throw new Error("no workspace");
    return ws;
  };
  return {
    create: useMutation({ mutationFn: async (v: { title: string; fileIds?: string[]; layout?: string }) => {
        // The API takes 500 ids per request: create with the first, add the rest.
        const ids = v.fileIds ?? [];
        const album = await createAlbum(w(), { title: v.title, fileIds: ids.slice(0, MAX_IDS_PER_REQUEST), layout: v.layout });
        if (ids.length > MAX_IDS_PER_REQUEST) await inChunks(ids.slice(MAX_IDS_PER_REQUEST), (c) => addAlbumItems(w(), album.id, c));
        return album;
      }, onSuccess: invalidate }),
    setLayout: useMutation({ mutationFn: (v: { albumId: string; layout: string }) => updateAlbumLayout(w(), v.albumId, v.layout), onSuccess: invalidate }),
    add: useMutation({ mutationFn: (v: { albumId: string; fileIds: string[] }) => inChunks(v.fileIds, (c) => addAlbumItems(w(), v.albumId, c)), onSuccess: invalidate }),
    // No onSuccess-only invalidate: a 409 (in_home_folder) removed nothing, so there is nothing to refresh.
    remove: useMutation({ mutationFn: (v: { albumId: string; fileIds: string[] }) => inChunks(v.fileIds, (c) => removeAlbumItems(w(), v.albumId, c)), onSuccess: invalidate }),
    setMembers: useMutation({
      mutationFn: (v: { albumId: string; members: AlbumMember[]; base?: AlbumMember[] }) => setAlbumMembers(w(), v.albumId, v.members, v.base),
      onSuccess: (members, v) => {
        // The stored list goes straight into the album's entry: the sheet opened next starts from it.
        if (members) qc.setQueryData<AlbumDetail>(albumKey(ws, v.albumId), (old) => old && { ...old, members });
        return invalidate();
      },
    }),
    archive: useMutation({ mutationFn: (fileIds: string[]) => inChunks(fileIds, (c) => archivePhotos(w(), c)), onSuccess: invalidate }),
    unarchive: useMutation({ mutationFn: (fileIds: string[]) => inChunks(fileIds, (c) => unarchivePhotos(w(), c)), onSuccess: invalidate }),
  };
}

// ── Memories ─────────────────────────────────────────────────────────────
// Same keys as web (apps/web/src/hooks/use-memories.ts): ['album-memories',
// ws, date] is the day's cards and a card's items sit under it
// (['album-memories', ws, date, 'items', key]); ['album-memory-prefs', ws] is
// the settings screen. Apart from ["albums", ws] on purpose: an album write
// does not change Memories.

export const MEMORIES_QUERY_ROOT = "album-memories";
export const MEMORY_PREFS_QUERY_ROOT = "album-memory-prefs";
export const memoriesKey = (ws: string | null, date: string) => [MEMORIES_QUERY_ROOT, ws, date] as const;
export const memoryItemsKey = (ws: string | null, date: string, key: string) => [MEMORIES_QUERY_ROOT, ws, date, "items", key] as const;
export const memoryPrefsKey = (ws: string | null) => [MEMORY_PREFS_QUERY_ROOT, ws] as const;

/** The day's cards, read for this phone's calendar day. */
export function useMemories(ws: string | null, enabled = true) {
  const date = localDateParam();
  return useQuery({
    queryKey: memoriesKey(ws, date),
    queryFn: () => getMemories(ws as string, { date }),
    enabled: !!ws && enabled,
    // The cards change once a day: no refetch on every focus.
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/**
 * One card's photos, in story order, for the day `date` (YYYY-MM-DD). The
 * story fixes `date` when it opens, so a story left open past midnight does
 * not re-read a card the new day no longer has (404).
 */
export function useMemoryItems(ws: string | null, key: string, date: string) {
  return useQuery({
    queryKey: memoryItemsKey(ws, date, key),
    queryFn: () => getMemoryItems(ws as string, key, { date }),
    enabled: !!ws && !!key,
    // An open story keeps its list: a re-read on reconnect (or app focus)
    // could 404 for a card a hide just pushed under its minimum.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function useMemoryPrefs(ws: string | null, enabled = true) {
  return useQuery({ queryKey: memoryPrefsKey(ws), queryFn: () => getMemoryPrefs(ws as string), enabled: !!ws && enabled, retry: false });
}

/**
 * The Memories writes. Each one marks the cards and the settings stale, but
 * never an open story's items: re-reading them after a hide can drop the card
 * under its minimum (items 404) and flip the story to its error. The story
 * drops what was hidden itself.
 */
export function useMemoryWrites(ws: string | null) {
  const qc = useQueryClient();
  const w = () => {
    if (!ws) throw new Error("no workspace");
    return ws;
  };
  const onSettled = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: [MEMORIES_QUERY_ROOT, ws], predicate: (q) => q.queryKey[3] !== "items" }),
      qc.invalidateQueries({ queryKey: memoryPrefsKey(ws) }),
    ]);
  return {
    dismiss: useMutation({ mutationFn: (key: string) => dismissMemory(w(), key), onSettled }),
    undismiss: useMutation({ mutationFn: (key: string) => undismissMemory(w(), key), onSettled }),
    hideFiles: useMutation({ mutationFn: (ids: string[]) => hideFromMemories(w(), ids), onSettled }),
    unhideFiles: useMutation({ mutationFn: (ids: string[]) => unhideFromMemories(w(), ids), onSettled }),
    setOff: useMutation({ mutationFn: (off: boolean) => setMemoriesOff(w(), off), onSettled }),
  };
}

// ── Share links ──────────────────────────────────────────────────────────
// Same keys as web (apps/web/src/hooks/use-album-links.ts): the album's links
// under ['album-links', ws, albumId], one link's comments under
// ['album-link-comments', ws, albumId, linkId]. Every write marks both stale
// (a reply or a delete changes the link's counts; a revoke ends the thread's
// writes).

export const ALBUM_LINKS_QUERY_ROOT = "album-links";
export const ALBUM_LINK_COMMENTS_QUERY_ROOT = "album-link-comments";
export const albumLinksKey = (ws: string | null, albumId: string) => [ALBUM_LINKS_QUERY_ROOT, ws, albumId] as const;
export const albumLinkCommentsKey = (ws: string | null, albumId: string, linkId: string) => [ALBUM_LINK_COMMENTS_QUERY_ROOT, ws, albumId, linkId] as const;

/** Pass enabled=false while the links flag is off: the route answers 404 then. */
export function useAlbumLinks(ws: string | null, albumId: string, enabled = true) {
  return useQuery({
    queryKey: albumLinksKey(ws, albumId),
    enabled: !!ws && !!albumId && enabled,
    queryFn: () => listAlbumLinks(ws as string, albumId),
    retry: false,
  });
}

/**
 * One link's thread (every photo's comments), paged from the newest back
 * (`before` cursor): each page is newest first and `fetchNextPage` loads
 * OLDER comments. The screen shows the loaded window oldest first.
 */
export function useLinkComments(ws: string | null, albumId: string, linkId: string | null) {
  return useInfiniteQuery({
    queryKey: albumLinkCommentsKey(ws, albumId, linkId ?? ""),
    enabled: !!ws && !!albumId && !!linkId,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => listLinkComments(ws as string, albumId, linkId as string, { fileId: "any", before: pageParam ?? undefined }),
    getNextPageParam: (last) => last.older_cursor,
    retry: false,
  });
}

export function useAlbumLinkWrites(ws: string | null, albumId: string) {
  const qc = useQueryClient();
  const w = () => {
    if (!ws) throw new Error("no workspace");
    return ws;
  };
  const onSuccess = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: [ALBUM_LINKS_QUERY_ROOT, ws, albumId] }),
      qc.invalidateQueries({ queryKey: [ALBUM_LINK_COMMENTS_QUERY_ROOT, ws, albumId] }),
    ]);
  return {
    create: useMutation({ mutationFn: (opts: AlbumLinkOptions) => createAlbumLink(w(), albumId, opts), onSuccess }),
    update: useMutation({ mutationFn: (v: { linkId: string; patch: Partial<AlbumLinkOptions> }) => updateAlbumLink(w(), albumId, v.linkId, v.patch), onSuccess }),
    revoke: useMutation({ mutationFn: (linkId: string) => revokeAlbumLink(linkId), onSuccess }),
    reply: useMutation({ mutationFn: (v: { linkId: string; body: string; fileId?: string }) => replyLinkComment(w(), albumId, v.linkId, v.fileId ? { file_id: v.fileId, body: v.body } : { body: v.body }), onSuccess }),
    remove: useMutation({ mutationFn: (v: { linkId: string; commentId: string }) => deleteLinkComment(w(), albumId, v.linkId, v.commentId), onSuccess }),
    block: useMutation({ mutationFn: (v: { linkId: string; visitorId: string; blocked: boolean }) => setVisitorBlocked(w(), albumId, v.linkId, v.visitorId, v.blocked), onSuccess }),
  };
}
