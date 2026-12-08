import type { MusicAlbumType } from "./api";

export const ALBUM_TYPES: readonly MusicAlbumType[] = ["album", "ep", "single", "live", "mixtape", "compilation"];

/** Phase 1 limits; the server enforces the same ones. */
export const ALBUM_LIMITS = { title: 120, artist: 120, genre: 60 } as const;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` naming a day that exists (2026-02-30 is not one). Empty is handled by the caller. */
export function isRealDate(s: string): boolean {
  const m = DATE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** The one place a release-date field is judged: empty is fine (saved as null), anything else must be a real date. */
export function releaseDateInvalid(raw: string): boolean {
  const s = raw.trim();
  return s !== "" && !isRealDate(s);
}

export function albumFieldsValid(f: { title: string; artist: string; genre: string; release: string }): boolean {
  const title = f.title.trim();
  return title.length >= 1 && title.length <= ALBUM_LIMITS.title && f.artist.trim().length <= ALBUM_LIMITS.artist && f.genre.trim().length <= ALBUM_LIMITS.genre && !releaseDateInvalid(f.release);
}
