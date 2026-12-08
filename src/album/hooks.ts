import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addAlbumItems, archivePhotos, createAlbum, getAlbum, getAlbumPlaces, getPlaceTrip, listAlbumCaptions, listAlbums, listPlaceTrips, putAlbumCaption, removeAlbumItems, setAlbumMembers, unarchivePhotos, updateAlbumLayout,
  type AlbumMember,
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
    setMembers: useMutation({ mutationFn: (v: { albumId: string; members: AlbumMember[] }) => setAlbumMembers(w(), v.albumId, v.members), onSuccess: invalidate }),
    archive: useMutation({ mutationFn: (fileIds: string[]) => inChunks(fileIds, (c) => archivePhotos(w(), c)), onSuccess: invalidate }),
    unarchive: useMutation({ mutationFn: (fileIds: string[]) => inChunks(fileIds, (c) => unarchivePhotos(w(), c)), onSuccess: invalidate }),
  };
}
