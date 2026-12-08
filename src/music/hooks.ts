import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addItems, createMusicList, deleteMusicList, ensureMusicHomeFolder, getLibrary, getMembers, getMusicHome, getMusicList, listItems, listMusic,
  recordPlay, removeItems, reorderItems, setMembers, updateMusicList,
  type LibraryParams, type LibraryView, type MusicCreateInput, type MusicKind, type MusicListPatch, type MusicMember,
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
    reorder: useMutation({ mutationFn: (v: { id: string; fileIds: string[] }) => reorderItems(w(), v.id, v.fileIds), onSuccess: invalidate }),
    setMembers: useMutation({
      mutationFn: (v: { id: string; members: Array<Pick<MusicMember, "principal_type" | "principal_id" | "role">> }) => setMembers(w(), v.id, v.members),
      onSuccess: invalidate,
    }),
    ensureHomeFolder: useMutation({ mutationFn: (v: { id: string }) => ensureMusicHomeFolder(w(), v.id), onSuccess: invalidate }),
    /** Fire-and-forget play history: does not refresh queries (Listen now reloads when opened). */
    recordPlay: useMutation({ mutationFn: (v: { fileId: string; listId?: string | null }) => recordPlay(w(), v.fileId, v.listId) }),
  };
}
