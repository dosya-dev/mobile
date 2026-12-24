import * as Crypto from "expo-crypto";

/**
 * The key a one-request upload goes out under (`X-Dosya-Idempotency-Key`).
 *
 * The server remembers for a day which file it stored under a key and answers a
 * repeat with that file instead of storing it again. That is what makes a repeat
 * after a lost answer safe, and only a repeat of the SAME upload may use the
 * key: under an old key, changed content would be answered with the old file.
 */
export interface UploadKey {
  /** A UUID v4 in lower case; the server takes nothing else. */
  key: string;
  /** What was sent under it (see `keyFor`). Absent until the first try. */
  sentFor?: string;
}

export function newUploadKey(): UploadKey {
  return { key: Crypto.randomUUID() };
}

/**
 * The key to send `what` under: the one the item has, unless that was already
 * used for something else.
 */
export function keyFor(saved: UploadKey | undefined, what: string): UploadKey {
  if (saved?.sentFor === what) return saved;
  const { key } = saved && saved.sentFor === undefined ? saved : newUploadKey();
  return { key, sentFor: what };
}
