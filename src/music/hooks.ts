import { useCallback, useEffect } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  addItems, createMusicList, deleteMusicList, ensureMusicHomeFolder, getLibrary, getMembers, getMusicHome, getMusicList, listItems, listMusic,
  recordPlay, removeItems, reorderItems, setMembers, updateMusicList,
  type LibraryParams, type LibraryView, type MusicCreateInput, type MusicItem, type MusicKind, type MusicListDetail, type MusicListPatch, type MusicMemberEntry,
} from "./api";

/** Every Music query sits under ["music", ws]; a write invalidates the whole root. */
export const musicRootKey = (ws: string | null) => ["music", ws] as const;
export const musicListsKey = (ws: string | null, kind?: MusicKind) => ["music", ws, "lists", kind ?? "all"] as const;
export const musicListKey = (ws: string | null, id: string) => ["music", ws, "list", id] as const;

/** The library and Listen now are recomputed over every song on the server: fresh for five minutes. */
export const MUSIC_STALE_MS = 5 * 60_000;
/** The library API's largest page. */
export const LIBRARY_PAGE = 500;

export function useMusicLists(ws: string | null, kind?: MusicKind) {
  return useQuery({ queryKey: musicListsKey(ws, kind), enabled: !!ws, queryFn: () => listMusic(ws as string, kind) });
}

export function useMusicList(ws: string | null, id: string) {
  return useQuery({ queryKey: musicListKey(ws, id), enabled: !!ws && !!id, queryFn: () => getMusicList(ws as string, id) });
}

export function useMusicItems(ws: string | null, id: string) {
  return useQuery({ queryKey: ["music", ws, "items", id], enabled: !!ws && !!id, queryFn: () => listItems(ws as string, id) });
}

export function useMusicMembers(ws: string | null, id: string, enabled = true) {
  return useQuery({ queryKey: ["music", ws, "members", id], enabled: !!ws && !!id && enabled, queryFn: () => getMembers(ws as string, id) });
}

/**
 * Read who has access again each time the share sheet opens, and hand the
 * answer to the list's own entry, which the sheet is filled from. Asked beside
 * that query on purpose: when it fails, the people on the screen are still
 * good to start from, and the screen must not turn into an error behind the
 * sheet. Returns the same read for the sheet's own use.
 */
export function useRereadMusicMembers(ws: string | null, id: string, visible: boolean) {
  const qc = useQueryClient();
  const reread = useCallback(async () => {
    if (!ws) return undefined;
    const key = musicListKey(ws, id);
    const seen = qc.getQueryState(key)?.dataUpdateCount;
    const members = await getMembers(ws, id);
    // A save or a refetch that landed meanwhile is newer than this answer.
    if (qc.getQueryState(key)?.dataUpdateCount === seen) qc.setQueryData<MusicListDetail>(key, (old) => old && { ...old, members });
    return members;
  }, [ws, id, qc]);
  useEffect(() => { if (visible) reread().catch(() => {}); }, [visible, reread]);
  return reread;
}

export function useMusicHome(ws: string | null) {
  return useQuery({ queryKey: ["music", ws, "home"], enabled: !!ws, queryFn: () => getMusicHome(ws as string), staleTime: MUSIC_STALE_MS });
}

/** One library view read 500 rows at a time; `fetchNextPage` continues from the server's cursor. */
export function useMusicLibrary(ws: string | null, view: LibraryView, opts: Omit<LibraryParams, "view" | "cursor" | "limit"> & { enabled?: boolean } = {}) {
  const { enabled = true, ...params } = opts;
  return useInfiniteQuery({
    queryKey: ["music", ws, "library", view, params],
    queryFn: ({ pageParam }) => getLibrary(ws as string, { ...params, view, cursor: pageParam, limit: LIBRARY_PAGE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: !!ws && enabled,
    staleTime: MUSIC_STALE_MS,
  });
}

/**
 * Moves of songs, stored one after the other: two sent at once can arrive the wrong way round, and the older
 * order would stay. The list on the screen takes the new order at once, because the next move is worked out
 * from it. It is read again only after the last move, or an answer in between would undo the ones waiting.
 */
let lastReorder: Promise<unknown> = Promise.resolve();
let movesWaiting = 0;
type Reorder = { id: string; fileIds: string[] };

function reorderInTurn(ws: string, v: Reorder): Promise<void> {
  const mine = lastReorder.then(() => reorderItems(ws, v.id, v.fileIds));
  lastReorder = mine.catch(() => {});
  return mine;
}

async function showOrder(qc: QueryClient, ws: string | null, v: Reorder): Promise<void> {
  const key = ["music", ws, "items", v.id];
  qc.setQueryData<{ items: MusicItem[]; hiddenCount: number }>(key, (old) => {
    if (!old) return old;
    const at = new Map(v.fileIds.map((fileId, i) => [fileId, i]));
    return { ...old, items: [...old.items].sort((a, b) => (at.get(a.file_id) ?? Infinity) - (at.get(b.file_id) ?? Infinity)) };
  });
  // A read under way still carries the order from before the move.
  await qc.cancelQueries({ queryKey: key }, { revert: false });
}

/** Every music write can change a list, its counts, the library shelves and Listen now at once, so each marks all of Music stale. */
export function useMusicMutations(ws: string | null) {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: musicRootKey(ws) });
  const w = () => {
    if (!ws) throw new Error("no workspace");
    return ws;
  };
  return {
    create: useMutation({ mutationFn: (v: MusicCreateInput) => createMusicList(w(), v), onSuccess: invalidate }),
    update: useMutation({ mutationFn: (v: { id: string; patch: MusicListPatch }) => updateMusicList(w(), v.id, v.patch), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (v: { id: string; keepFolder: boolean }) => deleteMusicList(w(), v.id, v.keepFolder), onSuccess: invalidate }),
    add: useMutation({ mutationFn: (v: { id: string; fileIds: string[] }) => addItems(w(), v.id, v.fileIds), onSuccess: invalidate }),
    removeItems: useMutation({ mutationFn: (v: { id: string; fileIds: string[] }) => removeItems(w(), v.id, v.fileIds), onSuccess: invalidate }),
    reorder: useMutation({
      onMutate: (v: Reorder) => { movesWaiting += 1; return showOrder(qc, ws, v); },
      mutationFn: (v: Reorder) => reorderInTurn(w(), v),
      // A refused move is read again too: the screen already shows it.
      onSettled: () => { movesWaiting -= 1; return movesWaiting === 0 ? invalidate() : undefined; },
    }),
    setMembers: useMutation({
      mutationFn: (v: { id: string; members: MusicMemberEntry[]; base?: MusicMemberEntry[] }) => setMembers(w(), v.id, v.members, v.base),
      onSuccess: (members, v) => {
        // The stored list goes straight into the list's entry: the sheet opened next starts from it.
        if (members) qc.setQueryData<MusicListDetail>(musicListKey(ws, v.id), (old) => old && { ...old, members });
        return invalidate();
      },
    }),
    ensureHomeFolder: useMutation({ mutationFn: (v: { id: string }) => ensureMusicHomeFolder(w(), v.id), onSuccess: invalidate }),
    /** Fire-and-forget play history: does not refresh queries (Listen now reloads when opened). */
    recordPlay: useMutation({ mutationFn: (v: { fileId: string; listId?: string | null }) => recordPlay(w(), v.fileId, v.listId) }),
  };
}
