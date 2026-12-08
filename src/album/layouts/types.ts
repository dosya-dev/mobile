import type { ReactElement } from "react";
import type { LibraryItem } from "@/library/api";
import type { AlbumRow } from "@/album/api";

/**
 * What the album screen hands whichever body draws the album's kind
 * (Gallery, Trip, Story, Board). The screen owns selection, removal, the
 * sheets and the header; a body draws the photos and reports what it loaded.
 */
export interface AlbumBodyProps {
  wsId: string;
  albumId: string;
  album: AlbumRow;
  /** Owner or editor: may rename, remove, caption. */
  canEdit: boolean;
  selecting: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** A long press on a tile (Board): enter selection with that photo picked. */
  onBeginSelect?: (id: string) => void;
  /** Every row the body has loaded, whenever they change (Live Photo twins go along on remove). */
  onLoadedFiles: (files: LibraryItem[]) => void;
  /** The description, privacy line and actions row. A Story draws it below its cover; the other kinds get it from the screen. */
  header?: ReactElement;
  /** Story only: whether the cover is on screen under the transparent header (false while loading, failed or empty). */
  onCover?: (shown: boolean) => void;
  /** Story only: whether the list has scrolled past the cover, so the header must turn solid. Called only when it flips. */
  onPastCover?: (past: boolean) => void;
  /** Shown when the album holds nothing. */
  empty: ReactElement;
}
