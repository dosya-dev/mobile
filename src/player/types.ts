/** One queue entry. Metadata comes from the listing row - no ID3 parsing in v1. */
export interface PlayerTrack {
  fileId: string;
  /** Filename without its final extension. */
  title: string;
  /** Folder name, or the workspace name for root-level queues. */
  artist: string;
  extension: string | null;
  /** size_bytes + updated_at from the listing - the cache invalidation key. */
  sizeBytes: number;
  modifiedAt: number;
  /**
   * The file version this entry stands for, when the source knows it. A saved
   * offline copy older than this is skipped while the newer one can be fetched.
   */
  version?: number;
  /** The workspace the file is in, when the source knows it: a queue plays on after another one was opened. */
  workspaceId?: string;
  /** "music" for queues started from Music: only those report plays. */
  source?: "music";
  /** The playlist or music album the song was played from (play reporting). */
  listId?: string | null;
  album?: string | null;
  durationMs?: number | null;
}
