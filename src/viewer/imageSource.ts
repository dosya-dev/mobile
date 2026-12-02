import { Dimensions, PixelRatio } from "react-native";
import { getAccessToken } from "@/auth/authStore";
import { fileRawUrl, fileThumbUrl } from "@/files/fileUrl";
import { gridThumbSize } from "@/files/thumbSource";
import type { FileDetail } from "@/files/types";

export interface ImageSource {
  uri: string;
  headers: Record<string, string>;
}

/** HEIC/HEIF is the one raster format the server actually decodes (see api thumbs/formats.ts). */
export function isHeic(mime: string, ext: string | null): boolean {
  const m = (mime || "").toLowerCase();
  const e = (ext || "").toLowerCase().replace(/^\./, "");
  return m === "image/heic" || m === "image/heif" || e === "heic" || e === "heif";
}

/**
 * Where the viewer reads an image from - and it is deliberately NOT the
 * presigned URL the rest of the stages use.
 *
 * A presigned URL carries a signature that changes on every call, so it is a
 * different cache key every time. Pointing the viewer at one meant expo-image
 * could never reuse what the file LIST had already downloaded (FileThumb loads
 * `/raw` with a bearer and `cachePolicy="disk"`), and could not even reuse its
 * own previous fetch of the same photo. Every open was a full re-download of
 * the original.
 *
 * The authenticated `/raw` URL is stable per file version, and is byte-for-byte
 * the URL FileThumb already cached - so a photo you have scrolled past in the
 * list opens from disk. That is the whole fix; keep this URL identical to
 * FileThumb's or the cache silently stops hitting.
 *
 * HEIC is the exception: `/thumb` genuinely decodes and downscales it to WebP
 * in one hop, so the viewer asks for the large derivative rather than an
 * original no native loader on Android can read.
 */
export function viewerImageSource(file: FileDetail, unlockToken?: string | null): ImageSource {
  const token = getAccessToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const ut = unlockToken ?? undefined;
  const uri = isHeic(file.mime_type, file.extension)
    ? fileThumbUrl(file.id, 1600, file.current_version, ut)
    : fileRawUrl(file.id, file.current_version, ut);
  return { uri, headers };
}

/** The derivative a 3-up grid tile on THIS screen asks for; FileThumb computes the same number. */
function deviceGridThumbSize(): 256 | 512 {
  return gridThumbSize(PixelRatio.getPixelSizeForLayoutSize(Dimensions.get("window").width / 3));
}

/**
 * The small derivative already on the phone, shown under the full image while
 * it loads, so the photo appears at once and sharpens a moment later instead
 * of opening on an empty stage.
 *
 * It must be the SAME URL a grid tile requested, or it is a second download
 * instead of a cache hit. That is the grid derivative at this screen's tile
 * size (files/thumbSource.ts, gridThumbSize): what the Images library and the
 * files grid show, and what the viewer's own pager loads for the photo on
 * either side before it is swiped to. It used to be a fixed 128 for JPEG and
 * 512 for HEIC, which stopped matching once tiles began asking by tile size:
 * every open then fetched a placeholder nobody had cached, and for a HEIC on a
 * small phone that 512 was a full server decode racing the 1600 one.
 *
 * Opened from the LIST (which caches 128) this is one small request rather
 * than a hit; the server makes these sizes at upload, so it is a short one.
 *
 * Formats the server does not derive (WebP, GIF) have nothing smaller to show.
 */
export function viewerImagePlaceholder(file: FileDetail, unlockToken?: string | null): ImageSource | null {
  const mime = (file.mime_type || "").toLowerCase();
  const ext = (file.extension || "").toLowerCase().replace(/^\./, "");
  const derived = isHeic(file.mime_type, file.extension)
    || mime === "image/jpeg" || ext === "jpg" || ext === "jpeg"
    || mime === "image/png" || ext === "png";
  if (!derived) return null;

  const token = getAccessToken();
  return {
    uri: fileThumbUrl(file.id, deviceGridThumbSize(), file.current_version, unlockToken ?? undefined),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  };
}
