/** An album's kind: how its page draws the photos (src/album/layouts). */
export type AlbumLayout = "gallery" | "trip" | "story" | "board";

const LAYOUTS: readonly AlbumLayout[] = ["gallery", "trip", "story", "board"];

/** Missing, null or unknown (an older server, a newer kind) reads as a gallery. */
export function layoutOf(album: { layout?: string | null } | null | undefined): AlbumLayout {
  const v = album?.layout;
  return LAYOUTS.includes(v as AlbumLayout) ? (v as AlbumLayout) : "gallery";
}

export const LAYOUT_LABEL_KEY = {
  gallery: "album.label.gallery",
  trip: "album.label.trip",
  story: "album.label.story",
  board: "album.label.board",
} as const;

/** The Story day a photo belongs to: the UTC date of `taken_at` (unix seconds), YYYY-MM-DD. Matches the API's storyDayKey. */
export function storyDayKey(takenAt: number): string {
  return new Date(takenAt * 1000).toISOString().slice(0, 10);
}
