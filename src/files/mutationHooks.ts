import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/ui/toast";
import * as m from "./mutations";
import { purgeTrashedFolder } from "./folderPurge";
import { moveItems, type MoveOutcome } from "./bulkMove";
import { markFilesChanged } from "./filesChanged";
import { travellingVideoId, type LivePairFields } from "./livePhotos";
import { answerLost } from "./moveAnswers";
import type { FileItem } from "./types";
import { t } from "@/lib/i18n";

export interface RemoveWithTwinOutcome { twinDeleted: boolean | null }

/** Move a still and, when asked, its Live Photo twin to the trash. The still's failure throws; the twin's is reported, so the caller still refreshes and leaves the deleted still. */
export async function removeWithTwin(f: LivePairFields, withTwin: boolean): Promise<RemoveWithTwinOutcome> {
  await m.trashFile(f.id);
  const videoId = withTwin ? travellingVideoId(f) : null;
  if (!videoId) return { twinDeleted: null };
  try { await m.trashFile(videoId); return { twinDeleted: true }; }
  catch { return { twinDeleted: false }; }
}

/** Copy a file, then a still's Live Photo video. The rule of removeWithTwin: the still's failure throws and the video stays with it; the video's is reported with the server's reason, because the still's copy is there by then. */
async function copyWithTwin(id: string, folderId?: string, twinId?: string): Promise<{ twinLeft: boolean; reason?: string }> {
  await m.copyFile(id, folderId);
  if (!twinId) return { twinLeft: false };
  try { await m.copyFile(twinId, folderId); return { twinLeft: false }; }
  catch (e) { return { twinLeft: true, ...(e instanceof Error && e.message ? { reason: e.message } : {}) }; }
}

/** Move a file and a still's Live Photo video, by the bulk move's rules. A file that did not go throws the server's own refusal, unless there is something to say about its video as well. */
async function moveWithTwin(id: string, folderId: string | null, twinId?: string): Promise<MoveOutcome> {
  let refusal: unknown;
  const outcome = await moveItems({ fileIds: [id], folderIds: [] }, folderId, twinId ? [{ id: twinId, still: id }] : [], {
    moveFile: (fileId, to) => m.moveFile(fileId, to).catch((e) => { if (fileId === id) refusal = e; throw e; }),
    moveFolder: m.moveFolder,
  });
  if (outcome.fail > 0 && outcome.videosLeft === 0) throw refusal;
  return outcome;
}

export function useFileMutations() {
  const qc = useQueryClient();
  // Every file mutation reaches the Library view too (same rows, grouped by
  // month), so the library cache is invalidated alongside the listing, and the
  // kept records with them. Awaited: onSuccess's return value is what makes
  // mutateAsync settle only after the caches are marked stale.
  const invalidateFiles = () => markFilesChanged(qc);
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
  // Without an answer nobody knows whether it happened. What is kept may be
  // wrong now, so it is read again rather than believed.
  const onErrorMaybeDone = (e: unknown) => { onError(e); if (answerLost(e)) void invalidateFiles(); };

  return {
    rename: useMutation({ mutationFn: (v: { id: string; name: string }) => m.renameFile(v.id, v.name), onSuccess: invalidateFiles, onError: onErrorMaybeDone }),
    move: useMutation({ mutationFn: (v: { id: string; folderId: string | null; twinId?: string }) => moveWithTwin(v.id, v.folderId, v.twinId), onSuccess: invalidateFiles, onError: onErrorMaybeDone }),
    copy: useMutation({ mutationFn: (v: { id: string; folderId?: string; twinId?: string }) => copyWithTwin(v.id, v.folderId, v.twinId), onSuccess: invalidateFiles, onError }),
    remove: useMutation({ mutationFn: (id: string) => m.trashFile(id), onSuccess: (_r, id) => markFilesChanged(qc, [id]), onError: onErrorMaybeDone }),
    removeWithTwin: useMutation({
      mutationFn: (v: { file: FileItem; withTwin: boolean }) => removeWithTwin(v.file, v.withTwin),
      // Said here, not by the callers: the photo's own screen may be gone by the
      // time the video is refused, and its callbacks with it.
      onSuccess: (outcome, { file }) => {
        if (outcome.twinDeleted === false) toast(t("files.error.photoMovedToTrashButItsVideoCouldNotBeDeleted"), "error");
        return markFilesChanged(qc, [file.id]);
      },
      onError: onErrorMaybeDone,
    }),
    restore: useMutation({ mutationFn: (id: string) => m.restoreFile(id), onSuccess: invalidateFiles, onError: onErrorMaybeDone }),
    favourite: useMutation({ mutationFn: (v: { workspaceId: string; fileId?: string; folderId?: string }) => m.addFavourite(v.workspaceId, { fileId: v.fileId, folderId: v.folderId }), onSuccess: () => { invalidateFiles(); qc.invalidateQueries({ queryKey: ["favourites"] }); }, onError }),
    unfavourite: useMutation({ mutationFn: (v: { workspaceId: string; fileId?: string; folderId?: string }) => m.removeFavourite(v.workspaceId, { fileId: v.fileId, folderId: v.folderId }), onSuccess: () => { invalidateFiles(); qc.invalidateQueries({ queryKey: ["favourites"] }); }, onError }),
    createFolder: useMutation({ mutationFn: (v: { workspaceId: string; parentId: string | null; name: string }) => m.createFolder(v.workspaceId, v.parentId, v.name), onSuccess: invalidateFiles, onError }),
    renameFolder: useMutation({ mutationFn: (v: { id: string; name: string }) => m.renameFolder(v.id, v.name), onSuccess: invalidateFiles, onError }),
    // Looped, not fired once: an answer of 202 says work remains. The outcome
    // is handed to the caller so the toast can tell the truth about it.
    removeFolder: useMutation({
      mutationFn: (id: string) => purgeTrashedFolder(() => m.trashFolder(id)),
      onSuccess: invalidateFiles,
      onError,
    }),
    moveFolder: useMutation({ mutationFn: (v: { id: string; parentId: string | null }) => m.moveFolder(v.id, v.parentId), onSuccess: invalidateFiles, onError }),
    restoreVersion: useMutation({ mutationFn: (v: { id: string; versionNumber: number }) => m.restoreVersion(v.id, v.versionNumber), onSuccess: (_r, v) => { invalidateFiles(); qc.invalidateQueries({ queryKey: ["file", v.id] }); }, onError }),
  };
}
