import { Alert } from "react-native";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
// Not only for duplicates: moves any files to the trash and says how many went.
import { deleteDuplicates as moveFilesToTrash } from "@/duplicates/api";
import { toast } from "@/ui/toast";
import { useT } from "@/lib/i18n";
import { byteCount } from "@/lib/format-locale";
import { liveTwinIds, liveTwins } from "@/files/bulkMove";
import { markFilesChanged } from "@/files/filesChanged";
import type { LivePairFields } from "@/files/livePhotos";
import { InHomeFolderError } from "./api";
import { useAlbumMutations } from "./hooks";

/**
 * Remove photos from an album.
 *
 * Pointers just go. Photos that live in the album's own folder cannot be
 * "removed" without moving or deleting the file, so the server refuses with
 * 409 in_home_folder and removes nothing; we then offer the two honest ways
 * out, through the app's existing flows: the folder picker (move) and the
 * trash. Nothing is deleted without that second, explicit choice.
 *
 * A Live Photo's twin video is collapsed under its still, so the server never
 * names it; `loadedFiles`, the rows the album has loaded, do. By the rules
 * Files uses, a move takes it along and the trash asks about it first.
 */
export function useRemoveFromAlbum(wsId: string | null, albumId: string, loadedFiles: () => readonly LivePairFields[] = () => []) {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const m = useAlbumMutations(wsId);

  /** `rows` name the videos that go along with these photos; without them the photos go alone. */
  const trash = async (ids: string[], rows: readonly LivePairFields[] = []) => {
    if (!wsId) return;
    try {
      // At most 500 ids a request, and the count is the server's: it leaves out
      // what this person may not delete.
      const { deleted, total } = await moveFilesToTrash(wsId, ids, rows);
      await Promise.all([
        markFilesChanged(qc, [...ids, ...liveTwinIds(rows, new Set(ids))]),
        qc.invalidateQueries({ queryKey: ["albums", wsId] }),
      ]);
      if (deleted === 0) toast(t("duplicates.error.couldNotMoveThoseToTrash"), "error");
      else toast(deleted === total
        ? t("files.status.movedToTrashInFiles")
        : t("duplicates.status.movedDeletedOfTotalToTrash", { deleted: byteCount(deleted), total: byteCount(total) }));
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
    }
  };

  const askThenTrash = (ids: string[]) => {
    const rows = loadedFiles();
    const videos = liveTwinIds(rows, new Set(ids));
    if (videos.length === 0) return void trash(ids);
    const one = ids.length === 1;
    Alert.alert(
      one ? t("files.description.deletePhoto") : t("common.label.livePhotoVideo"),
      one ? t("files.description.alsoDeleteItsLivePhotoVideo") : t("files.label.countPluralOneVideoOtherVideos", { count: videos.length }),
      [
        { text: t("files.action.keepVideo"), onPress: () => void trash(ids) },
        { text: one ? t("files.action.deleteBoth") : t("common.action.moveToTrash"), style: "destructive", onPress: () => void trash(ids, rows) },
        { text: t("common.cancel"), style: "cancel" },
      ],
    );
  };

  const promptMoveOrTrash = (ids: string[]) => {
    Alert.alert(
      t("album.heading.thesePhotosLiveInTheAlbumSFolder"),
      t("album.description.toTakeThemOutMoveThemToAnotherFolderOrToTheTrash"),
      [
        {
          text: t("files.action.moveToFolder"),
          onPress: () => {
            const twins = liveTwins(loadedFiles(), new Set(ids));
            router.push({
              pathname: "/pick-destination",
              params: {
                ...(wsId ? { workspaceId: wsId } : {}),
                fileIds: ids.join(","), mode: "move",
                ...(twins.length ? { twinIds: twins.map((tw) => tw.id).join(","), twinOf: twins.map((tw) => tw.still).join(",") } : {}),
              },
            });
          },
        },
        { text: t("common.action.moveToTrash"), style: "destructive", onPress: () => askThenTrash(ids) },
        { text: t("common.cancel"), style: "cancel" },
      ],
    );
  };

  return (fileIds: string[], onDone?: () => void) => {
    if (fileIds.length === 0) return;
    m.remove.mutate(
      { albumId, fileIds },
      {
        onSuccess: () => {
          toast(t("album.status.removedFromAlbum"));
          onDone?.();
        },
        onError: (e) => {
          if (e instanceof InHomeFolderError && e.fileIds.length === 0) {
            // A 409 that names nothing: nothing to offer, and no pointer to retry blindly.
            toast(t("common.error.somethingWentWrong"), "error");
            return;
          }
          if (e instanceof InHomeFolderError) {
            onDone?.();
            // The server removed nothing: take out the plain pointers now, and
            // ask only about the photos that live in the folder.
            const held = new Set(e.fileIds);
            const pointers = fileIds.filter((id) => !held.has(id));
            if (pointers.length > 0) {
              m.remove.mutate(
                { albumId, fileIds: pointers },
                {
                  // A second in_home_folder (the folder changed meanwhile) is
                  // the normal error, never the raw code.
                  onError: (err) => toast(err instanceof Error && !(err instanceof InHomeFolderError) ? err.message : t("common.error.somethingWentWrong"), "error"),
                },
              );
            }
            promptMoveOrTrash(e.fileIds);
            return;
          }
          toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
        },
      },
    );
  };
}
