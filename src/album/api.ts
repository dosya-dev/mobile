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
import { albumSearchParams, type ParsedAlbumQuery } from "./searchQuery";
import { MAX_IDS_PER_REQUEST } from "./chunk";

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

/**
 * How many photos the workspace already holds in Files, for Album's intro.
 * `total` rides on the Library listing's first page; ten rows is the smallest
 * honest ask (the same call web's intro makes).
 */
export async function countLibraryPhotos(ws: string): Promise<number> {
  const data = await apiRequest<{ ok: true; total?: number }>(`/api/library?${q(ws, { kind: "photos", limit: "10" })}`);
  return data.total ?? 0;
}

export async function listAlbums(ws: string): Promise<AlbumSummary[]> {
  const data = await apiRequest<{ ok: true; albums?: AlbumSummary[] }>(`/api/albums?${q(ws)}`);
  return data.albums ?? [];
}

export async function createAlbum(ws: string, input: { title: string; fileIds?: string[]; layout?: string }): Promise<AlbumRow> {
  const body: Record<string, unknown> = { workspace_id: ws, title: input.title };
  if (input.layout) body.layout = input.layout;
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

/**
 * Replaces the member list. With `base`, the list the edit was made on, the
 * server applies only the difference to the list it has. Answers the stored
 * list, or null when the answer carries none.
 */
export async function setAlbumMembers(ws: string, albumId: string, members: AlbumMember[], base?: AlbumMember[]): Promise<AlbumMember[] | null> {
  const data = await apiRequest<{ ok: true; members?: AlbumMember[] }>(`/api/albums/${id(albumId)}/members`, { method: "PUT", body: { workspace_id: ws, members, base } });
  return data.members ?? null;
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
  /** The route: every place in the order the trip reached it. Absent on an older server, which then draws no mini-map. */
  stops?: TripStop[];
}

/** One stop on a trip's route, as the Places card's mini-map draws it. */
export interface TripStop {
  key: string;
  name: string;
  count: number;
  latitude: number;
  longitude: number;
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
  /** Where the place sits on the map; absent on an older server, which then gets no route map. */
  latitude?: number;
  longitude?: number;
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

/**
 * True when a search route refused because Album, or search inside it, is off
 * for this workspace (404 album_not_enabled or album_search_not_enabled): say
 * "not available", never offer a retry.
 */
export function isAlbumSearchOff(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && (err.message === "album_not_enabled" || err.message === "album_search_not_enabled");
}

/** GET /api/albums/places/trip: one trip with its photos grouped by place. 404 when the id no longer names a trip. */
export async function getPlaceTrip(ws: string, tripId: string): Promise<PlaceTripDetail> {
  const data = await apiRequest<{ ok: true } & PlaceTripDetail>(`/api/albums/places/trip?${q(ws, { id: tripId, tz_offset: tzOffset() })}`);
  return { trip: data.trip, sections: data.sections ?? [] };
}

/** One place on an album's Trip map: a Places trip section without `from`/`to`, which this route does not send. */
export type AlbumPlaceSection = Omit<PlaceSection, "from" | "to">;

export interface AlbumPlaces {
  sections: AlbumPlaceSection[];
  /** Photos and videos with no location; nothing is dropped. */
  noLocation: LibraryItem[];
  truncated: boolean;
}

/** PATCH /api/albums/:id: change the album's kind. Photos, members and folder stay. */
export async function updateAlbumLayout(ws: string, albumId: string, layout: string): Promise<AlbumRow> {
  const data = await apiRequest<{ ok: true; album: AlbumRow }>(`/api/albums/${id(albumId)}`, { method: "PATCH", body: { workspace_id: ws, layout } });
  return data.album;
}

export async function listAlbumCaptions(ws: string, albumId: string): Promise<{ day: string; caption: string }[]> {
  const data = await apiRequest<{ ok: true; captions?: { day: string; caption: string }[] }>(`/api/albums/${id(albumId)}/captions?${q(ws)}`);
  return data.captions ?? [];
}

/** An empty caption deletes the day's caption. */
export async function putAlbumCaption(ws: string, albumId: string, day: string, caption: string): Promise<void> {
  await apiRequest(`/api/albums/${id(albumId)}/captions/${id(day)}`, { method: "PUT", body: { workspace_id: ws, caption } });
}

export async function getAlbumPlaces(ws: string, albumId: string): Promise<AlbumPlaces> {
  const data = await apiRequest<{ ok: true; sections?: AlbumPlaceSection[]; no_location?: LibraryItem[]; truncated?: boolean }>(
    `/api/albums/${id(albumId)}/places?${q(ws, { tz_offset: tzOffset() })}`,
  );
  return { sections: data.sections ?? [], noLocation: data.no_location ?? [], truncated: data.truncated === true };
}

// ── Search inside Photos (GET /api/albums/search and /search/place) ─────
// Mirrors apps/web/src/lib/album-api.ts searchAlbum / searchAlbumPlace.

/** A search hit: a Library row, marked when it sits in the viewer's own archive. */
export interface SearchItem extends LibraryItem {
  /** Absent only on a row built on this phone (a person alone), whose archive state is unknown. */
  archived?: boolean;
  /** How it matched: what is in the photo (AI search) or its name, camera or place. */
  match?: "content" | "meta";
}

/** A place whose name matched, with how many of the viewer's photos are there. */
export interface SearchPlace {
  /** A town index or `cc:<CC>`: the place screen's route key. */
  key: string;
  name: string;
  country_code: string;
  country: string;
  count: number;
  cover_file_id: string;
}

/**
 * What the search says about the AI content part. `reason: null` with
 * `available: false` means it was not asked (a later page, no text), not that
 * it is missing.
 */
export interface SearchContent {
  available: boolean;
  partial?: boolean;
  reason: null | "not_in_plan" | "off" | "busy" | "unavailable";
  /** The viewer may switch AI search on in Settings (owner, or change_ai_search). */
  can_enable: boolean;
  indexing_pending: number;
}

export interface AlbumSearchResult {
  places: SearchPlace[];
  albums: AlbumSummary[];
  items: SearchItem[];
  /** Page on this, never on page length: a page may come back short with more behind it. */
  nextCursor: string | null;
  content: SearchContent;
}

export const CONTENT_NOT_ASKED: SearchContent = { available: false, reason: null, can_enable: false, indexing_pending: 0 };

/**
 * One page of search results. Only the parsed query's q, range and country
 * codes travel (albumSearchParams); the person stays on this phone. With
 * `idsOnly` the server answers up to 1,000 ranked rows and nothing else, for
 * a caller that keeps only one person's photos.
 */
export async function searchAlbum(
  ws: string,
  p: ParsedAlbumQuery,
  opts: { cursor?: string | null; idsOnly?: boolean; signal?: AbortSignal; tzOffset?: number } = {},
): Promise<AlbumSearchResult> {
  const params = albumSearchParams(p, opts.tzOffset ?? -new Date().getTimezoneOffset());
  params.set("workspace_id", ws);
  if (opts.cursor) params.set("cursor", opts.cursor);
  if (opts.idsOnly) params.set("ids_only", "1");
  const data = await apiRequest<{
    ok: true; places?: SearchPlace[]; albums?: AlbumSummary[]; items?: SearchItem[]; next_cursor?: string | null; content?: SearchContent;
  }>(`/api/albums/search?${params.toString()}`, opts.signal ? { signal: opts.signal } : {});
  return {
    places: data.places ?? [],
    albums: data.albums ?? [],
    items: data.items ?? [],
    nextCursor: data.next_cursor ?? null,
    content: data.content ?? CONTENT_NOT_ASKED,
  };
}

export interface AlbumPlacePage {
  place: { key: string; name: string; country_code: string; country: string };
  items: SearchItem[];
  nextCursor: string | null;
  /** The server read only the newest PLACES_MAX_ITEMS geotagged photos. */
  truncated: boolean;
}

/** One page of a search place's photos, newest first. */
export async function searchAlbumPlace(ws: string, key: string, cursor?: string | null): Promise<AlbumPlacePage> {
  const extra: Record<string, string> = { key, tz_offset: tzOffset() };
  if (cursor) extra.cursor = cursor;
  const data = await apiRequest<{ ok: true; place: AlbumPlacePage["place"]; items?: SearchItem[]; next_cursor?: string | null; truncated?: boolean }>(
    `/api/albums/search/place?${q(ws, extra)}`,
  );
  return { place: data.place, items: data.items ?? [], nextCursor: data.next_cursor ?? null, truncated: data.truncated === true };
}

/** `prev` then the items of `next` not already shown (an offset cursor may repeat a row). */
export function mergeSearchItems<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const seen = new Set(prev.map((x) => x.id));
  const out = [...prev];
  for (const x of next) {
    if (seen.has(x.id)) continue;
    seen.add(x.id);
    out.push(x);
  }
  return out;
}

// ── Memories (GET /api/albums/memories, /items, /dismiss, /hidden-files, /prefs) ──
// Mirrors apps/web/src/lib/album-api.ts getMemories ... setMemoriesOff.

export type MemoryKind = "on_this_day" | "trip_anniversary" | "recent_trip" | "month_highlights";

/**
 * One Memories card. `key` is `otd:YYYY-MM-DD`, `otdw:YYYY-MM-DD` (the week
 * around that day), `trip:<firstUnix>-<lastUnix>` or `month:YYYY-MM`.
 * `from`/`to` are the first and last photo's `taken_at` (unix seconds).
 */
export interface MemoryCard {
  key: string;
  kind: MemoryKind;
  title_parts: { years_ago?: number; window?: "day" | "week"; places?: string[]; month?: string };
  from: number;
  to: number;
  count: number;
  cover_file_id: string;
  years_ago?: number;
}

/** The person's own Memories settings: the switch and what they hid. */
export interface MemoryPrefs {
  memories_off: boolean;
  /** "MM-DD" month-days whose photos never show in Memories. */
  hidden_days: string[];
  /** Hidden cards (every key but `day:`), newest first. */
  dismissed: { key: string; created_at: number }[];
  /** Photos hidden from Memories that the person can still open, newest hidden first. */
  hidden_files: LibraryItem[];
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * The viewer's own calendar day as YYYY-MM-DD. Memories are picked for the
 * day on this phone's clock; the server accepts it when it lies within one
 * day of its UTC date, which every real zone does.
 */
export function localDateParam(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

type MemoryDay = { tzOffset?: number; date?: string };
const dayParams = (opts: MemoryDay = {}) => ({ tz_offset: opts.tzOffset !== undefined ? String(opts.tzOffset) : tzOffset(), date: opts.date ?? localDateParam() });

/** The person's cards for today. Memories turned off answer `memories_off: true` with no cards. */
export async function getMemories(ws: string, opts?: MemoryDay): Promise<{ memories_off: boolean; cards: MemoryCard[] }> {
  const data = await apiRequest<{ ok: true; memories_off?: boolean; cards?: MemoryCard[] }>(`/api/albums/memories?${q(ws, dayParams(opts))}`);
  return { memories_off: data.memories_off === true, cards: data.cards ?? [] };
}

/** One card and its photos, in story order. */
export async function getMemoryItems(ws: string, key: string, opts?: MemoryDay): Promise<{ card: MemoryCard; items: LibraryItem[] }> {
  const data = await apiRequest<{ ok: true; card: MemoryCard; items?: LibraryItem[] }>(`/api/albums/memories/items?${q(ws, { key, ...dayParams(opts) })}`);
  return { card: data.card, items: data.items ?? [] };
}

/** Hide a card for this person; `day:MM-DD` hides every photo on that month-day. */
export async function dismissMemory(ws: string, key: string): Promise<void> {
  await apiRequest("/api/albums/memories/dismiss", { method: "POST", body: { workspace_id: ws, key } });
}

export async function undismissMemory(ws: string, key: string): Promise<void> {
  await apiRequest("/api/albums/memories/dismiss", { method: "DELETE", body: { workspace_id: ws, key } });
}

async function memoryHiddenWrite(method: "POST" | "DELETE", ws: string, fileIds: string[]): Promise<void> {
  for (let i = 0; i < fileIds.length; i += MAX_IDS_PER_REQUEST) {
    await apiRequest("/api/albums/memories/hidden-files", { method, body: { workspace_id: ws, file_ids: fileIds.slice(i, i + MAX_IDS_PER_REQUEST) } });
  }
}

/** Keep these photos out of this person's Memories (nothing else changes). */
export const hideFromMemories = (ws: string, fileIds: string[]): Promise<void> => memoryHiddenWrite("POST", ws, fileIds);
export const unhideFromMemories = (ws: string, fileIds: string[]): Promise<void> => memoryHiddenWrite("DELETE", ws, fileIds);

export async function getMemoryPrefs(ws: string): Promise<MemoryPrefs> {
  const data = await apiRequest<{ ok: true } & Partial<MemoryPrefs>>(`/api/albums/memories/prefs?${q(ws)}`);
  return {
    memories_off: data.memories_off === true,
    hidden_days: data.hidden_days ?? [],
    dismissed: data.dismissed ?? [],
    hidden_files: data.hidden_files ?? [],
  };
}

export async function setMemoriesOff(ws: string, off: boolean): Promise<void> {
  await apiRequest("/api/albums/memories/prefs", { method: "PUT", body: { workspace_id: ws, memories_off: off } });
}

/** A Memories read refused for this role (403): say so calmly, never offer a retry. */
export function isForbidden(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403;
}

// ── Share links (B4) ─────────────────────────────────────────────────────
// apps/api/src/pages/api/albums/[id]/links/*. Same functions as web's
// album-api.ts. `token` and `url` are null for a caller who may not hand the
// link out (no create_share_links, or not the creator without
// view_all_shares): such a caller sees the link and its counts, never the URL.

export interface AlbumLink {
  id: string;
  token: string | null;
  url: string | null;
  created_by: string;
  created_at: number;
  /** Not revoked, not expired, and the album's folder is not in Trash. */
  live: boolean;
  revoked: boolean;
  expires_at: number | null;
  password_protected: boolean;
  max_downloads: number | null;
  lock_mode: "none" | "view_only";
  strip_metadata: boolean;
  title: string | null;
  message: string | null;
  comments_on: boolean;
  reactions_on: boolean;
  show_places: boolean;
  notify_owner: boolean;
  counts: { views: number; downloads: number; comments: number; hearts: number };
  /** What this caller may do, from the server; the UI reads only these. edit/revoke/moderate are false on a revoked link. */
  can: AlbumLinkCaps;
}

/** see_token: copy and share; edit: options; revoke: Revoke; moderate: reply, delete a comment, block a visitor. */
export interface AlbumLinkCaps { edit: boolean; revoke: boolean; moderate: boolean; see_token: boolean }

export interface AlbumLinkOptions {
  password?: string | null;
  /** Unix seconds; null for never. */
  expires_at?: number | null;
  max_downloads?: number | null;
  lock_mode?: "none" | "view_only";
  strip_metadata?: boolean;
  title?: string | null;
  message?: string | null;
  comments_on?: boolean;
  reactions_on?: boolean;
  show_places?: boolean;
  notify_owner?: boolean;
}

export type LinkCommentAuthor =
  | {
    kind: "visitor"; visitor_id: string; name: string; /** Owner and editor only. */ email: string | null; blocked: boolean;
    /** "link": this link's block (Unblock lifts it); "account": only the album owner's account block. */
    blocked_via?: "link" | "account" | null;
    dosya_user: boolean;
  }
  | { kind: "member"; user_id: string; name: string };

export interface LinkComment {
  id: string;
  file_id: string | null;
  body: string;
  created_at: number;
  author: LinkCommentAuthor;
}

export async function listAlbumLinks(ws: string, albumId: string): Promise<AlbumLink[]> {
  const data = await apiRequest<{ ok: true; links?: AlbumLink[] }>(`/api/albums/${id(albumId)}/links?${q(ws)}`);
  return data.links ?? [];
}

export async function createAlbumLink(ws: string, albumId: string, opts: AlbumLinkOptions): Promise<AlbumLink> {
  const data = await apiRequest<{ ok: true; link: AlbumLink }>(`/api/albums/${id(albumId)}/links`, { method: "POST", body: { workspace_id: ws, ...opts } });
  return data.link;
}

export async function updateAlbumLink(ws: string, albumId: string, linkId: string, patch: Partial<AlbumLinkOptions>): Promise<AlbumLink> {
  const data = await apiRequest<{ ok: true; link: AlbumLink }>(`/api/albums/${id(albumId)}/links/${id(linkId)}`, { method: "PATCH", body: { workspace_id: ws, ...patch } });
  return data.link;
}

/** Revoking stays on the share route, as for any folder link. */
export async function revokeAlbumLink(linkId: string): Promise<void> {
  await apiRequest(`/api/shares/${id(linkId)}/revoke`, { method: "POST" });
}

/** One page of a link's thread, NEWEST first; `before` (a page's `older_cursor`) loads the page before it. */
export async function listLinkComments(
  ws: string,
  albumId: string,
  linkId: string,
  opts: { fileId?: string | "any"; before?: string } = {},
): Promise<{ comments: LinkComment[]; older_cursor: string | null }> {
  const extra: Record<string, string> = { file_id: opts.fileId ?? "any" };
  if (opts.before) extra.before = opts.before;
  const data = await apiRequest<{ ok: true; comments?: LinkComment[]; older_cursor?: string | null }>(
    `/api/albums/${id(albumId)}/links/${id(linkId)}/comments?${q(ws, extra)}`,
  );
  return { comments: data.comments ?? [], older_cursor: data.older_cursor ?? null };
}

export async function replyLinkComment(ws: string, albumId: string, linkId: string, body: { file_id?: string; body: string }): Promise<void> {
  await apiRequest(`/api/albums/${id(albumId)}/links/${id(linkId)}/comments`, { method: "POST", body: { workspace_id: ws, ...body } });
}

/**
 * The DELETE routes take the workspace from the query or a JSON body
 * (member-door.ts deleteWorkspaceId); it is sent in both.
 */
export async function deleteLinkComment(ws: string, albumId: string, linkId: string, commentId: string): Promise<void> {
  await apiRequest(`/api/albums/${id(albumId)}/links/${id(linkId)}/comments/${id(commentId)}?${q(ws)}`, { method: "DELETE", body: { workspace_id: ws } });
}

export async function setVisitorBlocked(ws: string, albumId: string, linkId: string, visitorId: string, blocked: boolean): Promise<void> {
  await apiRequest(`/api/albums/${id(albumId)}/links/${id(linkId)}/visitors/${id(visitorId)}/block?${q(ws)}`, { method: blocked ? "POST" : "DELETE", body: { workspace_id: ws } });
}
