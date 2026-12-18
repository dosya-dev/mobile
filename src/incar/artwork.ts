import * as FileSystem from "expo-file-system/legacy";
import { getAccessToken } from "@/auth/authStore";
import { fileThumbUrl } from "@/files/fileUrl";
import { withTimeout } from "./timeout";

/**
 * Cover art for CarPlay rows. react-native-carplay loads a row's `imgUrl` with
 * a plain NSURLSession that carries no Authorization header, so the server
 * thumbnail is fetched here with the bearer token, written to the cache
 * directory once, and handed to the head unit as a file URL.
 */
const DIR = `${FileSystem.cacheDirectory ?? ""}carplay-art/`;
const COVER_TIMEOUT_MS = 4000;
const inflight = new Map<string, Promise<string | null>>();

async function fetchCover(fileId: string): Promise<string | null> {
  if (!FileSystem.cacheDirectory) return null;
  const dest = `${DIR}${fileId}.jpg`;
  const info = await FileSystem.getInfoAsync(dest);
  if (info.exists) return dest;
  const token = getAccessToken();
  if (!token) return null;
  await FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => undefined);
  const res = await FileSystem.downloadAsync(fileThumbUrl(fileId, 256), dest, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status !== 200) {
    await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => undefined);
    return null;
  }
  return dest;
}

/**
 * A `file://` URL for the cover, or null when there is none, the fetch failed,
 * or it did not arrive within the row's budget. A slow fetch keeps running so
 * the next build of the list finds it in the cache.
 */
export function coverFileUri(fileId: string | null | undefined): Promise<string | null> {
  if (!fileId) return Promise.resolve(null);
  let work = inflight.get(fileId);
  if (!work) {
    work = fetchCover(fileId).catch(() => null);
    inflight.set(fileId, work);
    void work.then((uri) => {
      if (uri === null) inflight.delete(fileId);
    });
  }
  return withTimeout(work, COVER_TIMEOUT_MS).catch(() => null);
}

/** Test seam. */
export function __resetArtworkForTests(): void {
  inflight.clear();
}
