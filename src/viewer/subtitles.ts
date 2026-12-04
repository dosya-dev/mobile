import { useEffect, useState } from "react";
import { getDownloadUrl, listFiles } from "@/files/api";
import type { FileItem } from "@/files/types";

/**
 * Sidecar captions: "Holiday.mkv" plays with "Holiday.srt" (or .vtt) from the
 * same folder, the way desktop players pick them up.
 *
 * Only the libVLC stage can show them. libVLC loads a subtitle file as a
 * "slave" of the stream (modules/dosya-vlc-player, subtitleUri). expo-video
 * 3.0, which plays everything else, has no API for an external subtitle file:
 * its VideoSource takes a uri, headers and metadata, and subtitleTrack only
 * selects tracks embedded in the video, which its native controls already
 * offer.
 */

const SUBTITLE_EXTENSIONS = ["srt", "vtt"] as const;

/** The name without its extension: "Trip.2026.mkv" -> "Trip.2026". */
export function baseName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * The caption file for `videoName` among `files`: the same base name with
 * .srt or .vtt ("Trip.srt"), else a language-tagged one ("Trip.en.srt"), the
 * app's language first. SubRip before WebVTT. Case-insensitive, as the names
 * come from every kind of device.
 */
export function pickSidecar<T extends Pick<FileItem, "id" | "name">>(
  files: readonly T[],
  videoName: string,
  language?: string | null,
): T | null {
  const base = baseName(videoName).toLowerCase();
  const lang = language?.toLowerCase().split("-")[0] ?? null;
  let best: { file: T; rank: number } | null = null;
  for (const f of files) {
    const name = f.name.toLowerCase();
    const ext = SUBTITLE_EXTENSIONS.findIndex((e) => name.endsWith(`.${e}`));
    if (ext < 0) continue;
    const stem = name.slice(0, name.length - SUBTITLE_EXTENSIONS[ext].length - 1);
    let rank: number;
    if (stem === base) rank = 0;
    else if (stem.startsWith(`${base}.`) && /^[a-z]{2,3}(-[a-z0-9]+)?$/.test(stem.slice(base.length + 1))) {
      const tag = stem.slice(base.length + 1).split("-")[0];
      rank = tag === lang ? 2 : 4;
    } else continue;
    rank += ext; // .srt (0) before .vtt (1)
    if (!best || rank < best.rank) best = { file: f, rank };
  }
  return best?.file ?? null;
}

/**
 * A presigned URL for the video's sidecar caption file, or null when there is
 * none (or the lookup failed: captions are a bonus, never a reason not to
 * play). Looks only in the video's own folder, with the listing's name search
 * narrowing it to files that start with the video's name.
 */
export async function findSidecarUrl(args: {
  workspaceId: string;
  folderId: string | null;
  videoName: string;
  language?: string | null;
}): Promise<string | null> {
  try {
    const page = await listFiles({
      workspaceId: args.workspaceId,
      folderId: args.folderId,
      q: baseName(args.videoName),
      perPage: 100,
    });
    const match = pickSidecar(page.files, args.videoName, args.language);
    return match ? await getDownloadUrl(match.id) : null;
  } catch {
    return null;
  }
}

/**
 * The sidecar URL for the video on screen, looked up only while `enabled`
 * (the libVLC route) and once per video. Null until found, and for none.
 */
export function useSidecarSubtitle(
  video: { id: string; name: string; folder_id?: string | null; workspace_id?: string } | null | undefined,
  workspaceId: string | null,
  enabled: boolean,
  language?: string | null,
): string | null {
  const ws = video?.workspace_id ?? workspaceId;
  const id = video?.id ?? null;
  const name = video?.name ?? "";
  const folderId = video?.folder_id ?? null;
  const [found, setFound] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!enabled || !id || !ws) return;
    let alive = true;
    void findSidecarUrl({ workspaceId: ws, folderId, videoName: name, language }).then((url) => {
      if (alive) setFound({ id, url });
    });
    return () => {
      alive = false;
    };
  }, [enabled, id, ws, folderId, name, language]);
  // Keyed by video: the previous file's captions never reach the next one.
  return enabled && found && found.id === id ? found.url : null;
}
