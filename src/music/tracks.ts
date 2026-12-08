import { Platform } from "react-native";
import { trackTitle } from "@/player/queue";
import { audioPlayable } from "@/viewer/audioSupport";
import type { PlayerTrack } from "@/player/types";
import type { AudioMeta, LibrarySong, MusicItem } from "./api";

/**
 * Music rows to player queue entries. Tags win; an empty tag falls back to
 * the file name (title) or nothing (artist).
 *
 * modifiedAt is part of the audio cache and tag store keys, so it must be the
 * same for a file wherever Music lists it (any playlist, the library). Music
 * rows carry no updated_at; the per-file tag read time (meta.read_at) is the
 * one per-file stamp both shapes have, and 0 when no tag row exists yet.
 * Never the per-list added_at.
 */
function fromRow(
  fileId: string,
  name: string,
  extension: string | null,
  sizeBytes: number,
  meta: Partial<AudioMeta> | null | undefined,
  listId: string | null,
): PlayerTrack {
  const m = meta ?? {};
  return {
    fileId,
    title: m.title || trackTitle(name),
    artist: m.artist || m.album_artist || "",
    extension,
    sizeBytes,
    modifiedAt: m.read_at ?? 0,
    source: "music",
    listId,
    album: m.album || null,
    durationMs: m.duration_ms ?? null,
  };
}

export function musicItemToTrack(item: MusicItem, listId: string | null): PlayerTrack {
  return fromRow(item.file_id, item.name, item.extension, item.size_bytes, item.meta, listId);
}

export function librarySongToTrack(song: LibrarySong): PlayerTrack {
  return fromRow(song.file_id, song.name, song.extension, song.size_bytes, song, null);
}

/** False for formats this phone's own decoder cannot play (iOS: ogg, opus, wma, mka). */
export function isPlayableTrack(t: PlayerTrack): boolean {
  return audioPlayable("", t.extension, Platform.OS);
}
