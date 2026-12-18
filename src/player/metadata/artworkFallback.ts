import { Asset } from "expo-asset";
import { fileKind } from "@/files/format";
import { coverFileUri } from "@/incar/artwork";
import type { PlayerTrack } from "../types";

/**
 * Artwork for a track that carries none of its own, so the system Now Playing
 * screen (lock screen, CarPlay) always has a picture to draw: the server
 * thumbnail for a video, and the dosya placeholder for everything else. Both
 * arrive as file URLs, which is what react-native-track-player downloads.
 * Never throws: a missing picture is a plain null.
 */
const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

let placeholder: Promise<string | null> | null = null;

function placeholderUri(): Promise<string | null> {
  if (!placeholder) {
    placeholder = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- bundled picture
      const asset = Asset.fromModule(require("../../../assets/carplay/artwork.png"));
      await asset.downloadAsync();
      return asset.localUri ?? asset.uri ?? null;
    })().catch(() => null);
  }
  return placeholder;
}

export async function fallbackArtworkUri(track: PlayerTrack): Promise<string | null> {
  const ext = (track.extension ?? "").toLowerCase();
  const mime = VIDEO_MIME_BY_EXT[ext];
  if (mime && fileKind(mime, ext) === "video") {
    const thumb = await coverFileUri(track.fileId).catch(() => null);
    if (thumb) return thumb;
  }
  return placeholderUri();
}

/** Test seam. */
export function __resetArtworkFallbackForTests(): void {
  placeholder = null;
}
