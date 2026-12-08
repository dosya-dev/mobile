import { getDownloadUrl } from "@/files/api";
import { savedCopy } from "@/offline/read";
import { getCachedUri } from "./cache";
import type { PlayerTrack } from "./types";

export const AUDIO_URL_TTL_SECONDS = 3600;

/**
 * Offline-first: a pinned (saved) copy wins, then the audio cache, then a
 * presigned URL with the audio ttl. A saved copy older than the version the
 * track stands for is skipped while the newer bytes can be fetched, and used
 * anyway when they cannot (offline, presign refused) - stale music beats
 * silence. A track with no known version takes any saved copy.
 * Locked files never reach here - the queue builder excludes them.
 */
export async function resolveTrackUrl(t: PlayerTrack): Promise<{ url: string; fromCache: boolean }> {
  const saved = await savedCopy(t.fileId).catch(() => null);
  if (saved && (t.version == null || saved.version >= t.version)) return { url: saved.uri, fromCache: true };
  const cached = await getCachedUri(t);
  if (cached) return { url: cached, fromCache: true };
  try {
    const url = await getDownloadUrl(t.fileId, undefined, AUDIO_URL_TTL_SECONDS);
    return { url, fromCache: false };
  } catch (e) {
    if (saved) return { url: saved.uri, fromCache: true };
    throw e;
  }
}
