import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { readPhotoMeta, type PhotoMeta } from "./exif.generated";

/** How much of a photo is read for its EXIF (the shared reader scans this far). */
export const META_HEAD_BYTES = 524_288;
export const THUMB_EDGE = 512;
export const THUMB_QUALITY = 0.75;

const EMPTY_META: PhotoMeta = { takenAt: null, lat: null, lng: null, width: null, height: null, orientation: null };

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/** Standard base64 (padding and whitespace tolerated) to bytes. Hermes has no atob guarantee for binary. */
export function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/[\s=]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let acc = 0;
  let at = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c]! : -1;
    if (v < 0) throw new Error("base64: bad character");
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, at);
}

function readHead(fileUri: string): Uint8Array {
  const h = new File(fileUri).open();
  try {
    return h.readBytes(META_HEAD_BYTES);
  } finally {
    h.close();
  }
}

function forget(uri: string | undefined): void {
  if (!uri) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // Best effort; see the note on makeThumb.
  }
}

/**
 * A photo's EXIF and a 512 px WebP thumbnail, made on the phone (B3).
 *
 * `fileUri` is plaintext in the Vault cache (or the picker's own copy). The
 * manipulator always writes its output to a file of its own in the app cache;
 * we ask for base64 as well and delete that file at once, so the thumbnail
 * survives only as the bytes we encrypt into the Space.
 *
 * Never throws: a photo the phone cannot decode (RAW, corrupt bytes, an
 * unsupported HEIC) gives `thumb: null` with whatever EXIF was readable, so
 * it still gets an index entry and a placeholder tile, and is never retried
 * forever.
 */
export async function makeThumb(fileUri: string): Promise<{ meta: PhotoMeta; thumb: { bytes: Uint8Array; ext: "webp" } | null }> {
  let meta: PhotoMeta = EMPTY_META;
  try {
    meta = readPhotoMeta(readHead(fileUri));
  } catch {
    meta = { ...EMPTY_META };
  }
  try {
    let w = meta.width;
    let h = meta.height;
    if (w && h && meta.orientation !== null && meta.orientation >= 5 && meta.orientation <= 8) [w, h] = [h, w];
    if (!w || !h) {
      // No size in the EXIF: decode once to learn it.
      const probe = await ImageManipulator.manipulate(fileUri).renderAsync();
      w = probe.width;
      h = probe.height;
      probe.release?.();
      meta = { ...meta, width: meta.width ?? w, height: meta.height ?? h };
    }
    const ctx = ImageManipulator.manipulate(fileUri);
    if (Math.max(w, h) > THUMB_EDGE) ctx.resize(w >= h ? { width: THUMB_EDGE } : { height: THUMB_EDGE });
    const ref = await ctx.renderAsync();
    let saved: { uri: string; base64?: string } | null = null;
    try {
      saved = await ref.saveAsync({ format: SaveFormat.WEBP, compress: THUMB_QUALITY, base64: true });
    } finally {
      forget(saved?.uri);
      ref.release?.();
    }
    if (!saved?.base64) return { meta, thumb: null };
    const bytes = base64ToBytes(saved.base64);
    return { meta, thumb: bytes.length > 0 ? { bytes, ext: "webp" } : null };
  } catch {
    return { meta, thumb: null };
  }
}
