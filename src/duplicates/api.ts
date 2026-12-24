import { apiRequest } from "@/api/client";
import { liveTwinIds } from "@/files/bulkMove";
import type { LivePairFields } from "@/files/livePhotos";
import { batchDelete, type BatchDeleteAnswer } from "@/files/mutations";
import { chunk, DELETE_CHUNK, type DuplicateGroup } from "./select";

export interface DuplicatesResponse {
  groups: DuplicateGroup[];
  total_groups: number;
  total_wasted_bytes: number;
  /** Files whose content hash is not computed yet. Above zero, the list is partial. */
  pending: number;
}

export async function getDuplicates(workspaceId: string, signal?: AbortSignal): Promise<DuplicatesResponse> {
  const qs = new URLSearchParams({ workspace_id: workspaceId });
  const res = await apiRequest<{
    ok: true;
    groups?: DuplicateGroup[];
    total_groups?: number;
    total_wasted_bytes?: number;
    scanning?: { pending: number };
  }>(`/api/duplicates?${qs.toString()}`, { signal });
  return {
    groups: res.groups ?? [],
    total_groups: res.total_groups ?? 0,
    total_wasted_bytes: res.total_wasted_bytes ?? 0,
    pending: res.scanning?.pending ?? 0,
  };
}

/** How many of the picked files are in the trash after this answer. */
function movedOf(picked: string[], videos: string[], res: BatchDeleteAnswer): number {
  // An answer without the ids is from an older API. What it left out may be a
  // picked file, so it is taken for one; without a count it moved everything.
  if (!res.deleted_ids) return Math.max(0, (res.deleted ?? picked.length + videos.length) - videos.length);
  const went = new Set(res.deleted_ids);
  const stayed = videos.filter((id) => !went.has(id)).length;
  // It says how many were there before, not which. The videos that did not go
  // are taken off first: a picked file that stayed must never be called moved.
  const before = Math.max(0, (res.already_trashed ?? 0) - stayed);
  return Math.min(picked.length, picked.filter((id) => went.has(id)).length + before);
}

/**
 * Move the selected copies to trash.
 *
 * Chunked because batch-delete caps file_ids at 500. `deleted` is how many are
 * there now by the server's answer, never what was asked: it leaves out a copy
 * that this person may not delete, and a dropped connection halfway through is
 * the normal case on a phone, not the exotic one. A copy that was in the trash
 * before counts. Throws only when a request failed before anything went.
 *
 * `files` are the rows that are loaded. By them a photo takes its Live Photo
 * video along, in the same request, so a refusal never splits the pair. The
 * video is not counted: nobody picked it.
 */
export async function deleteDuplicates(
  workspaceId: string,
  fileIds: string[],
  files: readonly LivePairFields[] = [],
): Promise<{ deleted: number; total: number }> {
  const along = new Set(liveTwinIds(files, new Set(fileIds)));
  let deleted = 0;
  for (const picked of chunk(fileIds, along.size > 0 ? DELETE_CHUNK / 2 : DELETE_CHUNK)) {
    const videos = liveTwinIds(files, new Set(picked)).filter((id) => along.has(id));
    try {
      deleted += movedOf(picked, videos, await batchDelete([...picked, ...videos], workspaceId));
    } catch (e) {
      if (deleted === 0) throw e;
      break;
    }
  }
  return { deleted, total: fileIds.length };
}
