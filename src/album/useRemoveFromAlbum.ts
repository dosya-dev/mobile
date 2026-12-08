import { Alert } from "react-native";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { batchDelete } from "@/files/mutations";
import { toast } from "@/ui/toast";
import { useT } from "@/lib/i18n";
import { liveTwinIds } from "@/files/bulkMove";
import { InHomeFolderError } from "./api";
import { inChunks } from "./chunk";
import { useAlbumMutations } from "./hooks";

type LiveRow = { id: string; live_video_id?: string | null };

/**
 * Remove photos from an album.
 *
 * Pointers just go. Photos that live in the album's own folder cannot be
 * "removed" without moving or deleting the file, so the server refuses with
 * 409 in_home_folder and removes nothing; we then offer the two honest ways
 * out, through the app's existing flows: the folder picker (move) and the
 * trash. Nothing is deleted without that second, explicit choice.
 *
 * Both take a Live Photo's twin video along, by the rule Files uses
 * (liveTwinIds over the rows the album has loaded, `loadedFiles`): the twin is
 * collapsed under its still, so the server never names it.
 */
export function useRemoveFromAlbum(wsId: string | null, albumId: string, loadedFiles: () => readonly LiveRow[] = () => []) {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const m = useAlbumMutations(wsId);

  const trash = async (ids: string[]) => {
    if (!wsId) return;
    try {
      const all = [...ids, ...liveTwinIds(loadedFiles(), new Set(ids))];
      // batch-delete takes at most 500 ids a request.
      await inChunks(all, async (chunk) => { await batchDelete(chunk, wsId); return chunk.length; });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["files"] }),
        qc.invalidateQueries({ queryKey: ["library"] }),
        qc.invalidateQueries({ queryKey: ["albums", wsId] }),
      ]);
      toast(t("files.status.movedToTrashInFiles"));
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
    }
  };

  const promptMoveOrTrash = (ids: string[]) => {
    Alert.alert(
      t("album.heading.thesePhotosLiveInTheAlbumSFolder"),
      t("album.description.toTakeThemOutMoveThemToAnotherFolderOrToTheTrash"),
      [
        {
          text: t("files.action.moveToFolder"),
          onPress: () => {
            const twins = liveTwinIds(loadedFiles(), new Set(ids));
            router.push({ pathname: "/pick-destination", params: { fileIds: ids.join(","), mode: "move", ...(twins.length ? { twinIds: twins.join(",") } : {}) } });
          },
        },
        { text: t("common.action.moveToTrash"), style: "destructive", onPress: () => void trash(ids) },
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
