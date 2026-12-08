/**
 * Typed calls for the Album routes (apps/api/src/pages/api/albums/*,
 * files/[id]/albums.ts, photos/archive.ts). Mirrors apps/web/src/lib/album-api.ts.
 *
 * Every call names the workspace: albums have no file_home row of their own,
 * so GET/DELETE take `workspace_id` in the query and writes in the body.
 * An album's items are read through the Library listing (src/library/api.ts,
 * scope `albumId`), so they share its page shape and grid.
 */
import { apiRequest, ApiError } from "@/api";
import type { LibraryItem } from "@/library/api";

export type AlbumRole = "viewer" | "contributor" | "editor";
/** What the caller may do in an album. `owner` is the creator, never a stored role. */
export type AlbumAccess = "owner" | AlbumRole;

/** One album as GET /api/albums lists it. */
export interface AlbumSummary {
  id: string;
  title: string;
  description: string | null;
  access: AlbumAccess;
  created_by: string;
  owner_name: string | null;
  cover: { file_id: string } | null;
  count: number;
  member_count: number;
  is_shared: boolean;
  /** Oldest and newest `taken_at` (unix seconds), null while empty. */
  from: number | null;
  to: number | null;
  home_folder_id: string | null;
  /** gallery | trip | story | board; absent on an older server. */
  layout?: string;
}

/** The stored album row (create and GET /api/albums/:id return it). */
export interface AlbumRow {
  id: string;
  created_by: string;
  title: string;
  description: string | null;
  cover_file_id: string | null;
  home_folder_id: string | null;
  sort_mode: string;
  layout?: string;
  created_at: number;
  updated_at: number;
}

export interface AlbumMember {
  principal_type: "user" | "workspace";
  principal_id: string;
  role: AlbumRole;
}

export interface AlbumDetail {
  album: AlbumRow;
  access: AlbumAccess;
  members: AlbumMember[];
  home_folder: { id: string | null; state: "ok" | "trashed" | "missing"; can_upload: boolean; reason: string | null };
}

/** Who may add photos, rename, remove and share. */
export const canEditAlbum = (a: AlbumAccess) => a === "owner" || a === "editor";
export const canAddToAlbum = (a: AlbumAccess) => a !== "viewer";

/**
 * DELETE /api/albums/:id/items refused because some photos live in the album's
 * home folder: removing them would mean moving or deleting files, so the server
 * removes nothing and names them. The caller offers move or trash instead.
 */
export class InHomeFolderError extends Error {
  readonly fileIds: string[];
  constructor(fileIds: string[]) {
    super("in_home_folder");
    this.name = "InHomeFolderError";
    this.fileIds = fileIds;
  }
}

const q = (ws: string, extra: Record<string, string> = {}) => new URLSearchParams({ workspace_id: ws, ...extra }).toString();
const id = (s: string) => encodeURIComponent(s);

export async function listAlbums(ws: string): Promise<AlbumSummary[]> {
  const data = await apiRequest<{ ok: true; albums?: AlbumSummary[] }>(`/api/albums?${q(ws)}`);
  return data.albums ?? [];
}

export async function createAlbum(ws: string, input: { title: string; fileIds?: string[] }): Promise<AlbumRow> {
  const body: Record<string, unknown> = { workspace_id: ws, title: input.title };
  if (input.fileIds && input.fileIds.length > 0) body.file_ids = input.fileIds;
  const data = await apiRequest<{ ok: true; album: AlbumRow }>("/api/albums", { method: "POST", body });
  return data.album;
}

export async function getAlbum(ws: string, albumId: string): Promise<AlbumDetail> {
  const data = await apiRequest<{ ok: true } & AlbumDetail>(`/api/albums/${id(albumId)}?${q(ws)}`);
  return { album: data.album, access: data.access, members: data.members ?? [], home_folder: data.home_folder };
}

export async function addAlbumItems(ws: string, albumId: string, fileIds: string[]): Promise<number> {
  const data = await apiRequest<{ ok: true; added?: number }>(`/api/albums/${id(albumId)}/items`, {
    method: "POST",
    body: { workspace_id: ws, file_ids: fileIds },
  });
  return data.added ?? 0;
}

/** Throws InHomeFolderError (nothing removed) when any of `fileIds` lives in the album's home folder. */
export async function removeAlbumItems(ws: string, albumId: string, fileIds: string[]): Promise<number> {
  try {
    const data = await apiRequest<{ ok: true; removed?: number }>(`/api/albums/${id(albumId)}/items`, {
      method: "DELETE",
      body: { workspace_id: ws, file_ids: fileIds },
    });
    return data.removed ?? 0;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && (err.message === "in_home_folder" || err.data?.error === "in_home_folder")) {
      const raw = err.data?.file_ids;
      // No list in the answer names nothing: never treat every requested id as held.
      const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
      throw new InHomeFolderError(ids);
    }
    throw err;
  }
}

export async function setAlbumMembers(ws: string, albumId: string, members: AlbumMember[]): Promise<void> {
  await apiRequest(`/api/albums/${id(albumId)}/members`, { method: "PUT", body: { workspace_id: ws, members } });
}

export async function archivePhotos(ws: string, fileIds: string[]): Promise<number> {
  const data = await apiRequest<{ ok: true; changed?: number }>("/api/photos/archive", { method: "POST", body: { workspace_id: ws, file_ids: fileIds } });
  return data.changed ?? 0;
}

export async function unarchivePhotos(ws: string, fileIds: string[]): Promise<number> {
  const data = await apiRequest<{ ok: true; changed?: number }>("/api/photos/archive", { method: "DELETE", body: { workspace_id: ws, file_ids: fileIds } });
  return data.changed ?? 0;
}

/** One place inside a trip (GET /api/albums/places). `name` is the town, else the country; key `unknown` is the unnamed place. */
export interface PlaceSummary {
  key: string;
  name: string;
  country_code: string | null;
  country: string | null;
  count: number;
}

/**
 * One trip on the Places tab: a run of geotagged photos and videos with no
 * gap over two days, at most a month long. `id` is `<firstUnix>-<lastUnix>` of its items, so it
 * changes when the trip gains photos at either end.
 */
export interface PlaceTrip {
  id: string;
  /** First and last `taken_at`, unix seconds. */
  from: number;
  to: number;
  /** The same first and last day as YYYY-MM-DD in the viewer's zone (tz_offset); print these. */
  from_day: string;
  to_day: string;
  count: number;
  /** Up to three place names for the title; `extra_places` more are left out. */
  title_places: string[];
  extra_places: number;
  /** Up to four photos for the card's collage. */
  cover_file_ids: string[];
  places: PlaceSummary[];
}

/** One place's photos and videos inside a trip, in the Library's row shape. */
export interface PlaceSection {
  key: string;
  name: string;
  country_code: string | null;
  country: string | null;
  from: number;
  to: number;
  from_day: string;
  to_day: string;
  count: number;
  items: LibraryItem[];
}

export interface PlaceTripDetail {
  trip: PlaceTrip;
  sections: PlaceSection[];
}

/** Minutes EAST of UTC: trips split on the viewer's local days (same sign as the Library's tz_offset). */
const tzOffset = () => String(-new Date().getTimezoneOffset());

/** The server groups at most this many photos and videos into trips (the newest). */
export const PLACES_MAX_ITEMS = 20_000;
/** The place key the server gives photos with neither a town nor a country near them. */
export const UNNAMED_PLACE_KEY = "unknown";

export interface PlaceTripList {
  trips: PlaceTrip[];
  /** True when there are more than PLACES_MAX_ITEMS such items and only the newest were grouped. */
  truncated: boolean;
}

/** GET /api/albums/places: the workspace's trips, newest first. */
export async function listPlaceTrips(ws: string): Promise<PlaceTripList> {
  const data = await apiRequest<{ ok: true; trips?: PlaceTrip[]; truncated?: boolean }>(`/api/albums/places?${q(ws, { tz_offset: tzOffset() })}`);
  return { trips: data.trips ?? [], truncated: data.truncated === true };
}

/** True when an album route refused because Album is off for this workspace (404 album_not_enabled). */
export function isAlbumNotEnabled(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.message === "album_not_enabled";
}

/** GET /api/albums/places/trip: one trip with its photos grouped by place. 404 when the id no longer names a trip. */
export async function getPlaceTrip(ws: string, tripId: string): Promise<PlaceTripDetail> {
  const data = await apiRequest<{ ok: true } & PlaceTripDetail>(`/api/albums/places/trip?${q(ws, { id: tripId, tz_offset: tzOffset() })}`);
  return { trip: data.trip, sections: data.sections ?? [] };
}
