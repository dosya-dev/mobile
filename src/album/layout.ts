/** An album's kind. Mobile shows it as a badge only; every album opens in the grid. */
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
