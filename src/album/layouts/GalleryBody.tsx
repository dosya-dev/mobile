import { useMemo } from "react";
import type { LibraryScope } from "@/library/api";
import { TimelineGrid } from "@/album/components/TimelineGrid";
import type { AlbumBodyProps } from "./types";

/** An album drawn as a Gallery: the month-grouped timeline grid of its photos and videos. */
export function GalleryBody({ wsId, albumId, album, selecting, selected, onToggle, onLoadedFiles, empty }: AlbumBodyProps) {
  const scope = useMemo<LibraryScope>(() => ({ albumId }), [albumId]);
  return (
    <TimelineGrid
      wsId={wsId}
      scope={scope}
      kind="media"
      onLoadedFiles={onLoadedFiles}
      selecting={selecting}
      selected={selected}
      onToggle={onToggle}
      viewerTitle={album.title}
      empty={empty}
    />
  );
}
