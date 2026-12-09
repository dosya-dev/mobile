/**
 * The hand-off from a finished Vault upload to the Vault album (B3).
 *
 * The store calls `vaultAlbumUploaded` after every successful upload, without
 * awaiting it. It does nothing unless a screen has registered a handler for
 * that very Space, which it does only while Album in Vault is on for it
 * (`useVaultAlbumUploads` in hooks.ts). A handler that throws is swallowed:
 * indexing a photo must never turn an upload that worked into a failure.
 *
 * This file stays free of the album code on purpose: the store imports it,
 * and the store must not pull the album, EXIF or places code onto its path.
 */
export interface VaultAlbumUpload {
  spaceId: string;
  fileId: string;
  folderId: string;
  name: string;
  /** The plaintext the picker left in the app's cache. The screen deletes it once the upload is done. */
  fileUri: string;
}

type Handler = (u: VaultAlbumUpload) => void;

/**
 * Every screen that registered, oldest first; the newest one handles. A stack,
 * not a single slot: the Space root and a subfolder each register, and popping
 * back from the subfolder must leave the root's handler in place.
 */
const registered: { spaceId: string; handler: Handler }[] = [];

/** Register the handler for one Space. Returns the function that removes this registration (and only it). */
export function setVaultAlbumUploadHandler(spaceId: string, handler: Handler): () => void {
  const mine = { spaceId, handler };
  registered.push(mine);
  return () => {
    const i = registered.lastIndexOf(mine);
    if (i >= 0) registered.splice(i, 1);
  };
}

export function vaultAlbumUploaded(u: VaultAlbumUpload): void {
  const current = registered[registered.length - 1];
  if (!current || current.spaceId !== u.spaceId) return;
  try {
    current.handler(u);
  } catch {
    // Best effort: the backfill picks the photo up on the next open.
  }
}
