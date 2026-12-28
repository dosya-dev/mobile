/**
 * What the backup has to say about one of its items when its upload starts.
 * It may have waited in the queue for hours with the app suspended, and
 * somebody else may have sent the file since. Answers null when the item is
 * not to be sent (whoever says so takes it off the queue), or a function that
 * is told of every progress. Set by the backup, which the queue does not
 * import.
 */
export type BackupUploadStart = (id: string) => Promise<(() => void) | null>;

let current: BackupUploadStart | null = null;

export function setBackupUploadStart(start: BackupUploadStart | null): void {
  current = start;
}

/** Undefined when nobody asked to be told. */
export async function startOfBackupUpload(id: string): Promise<(() => void) | null | undefined> {
  return await current?.(id);
}
