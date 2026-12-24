import { useState } from "react";
import { FlatList, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useFile, useWorkspaces, useFileList } from "@/files/hooks";
import { FolderRow } from "@/files/FolderRow";
import { useFileMutations } from "@/files/mutationHooks";
import { describeMoveOutcome, moveItems, withReason } from "@/files/bulkMove";
import { markFilesChanged } from "@/files/filesChanged";
import { useSelectionMoves } from "@/files/selection/selectionMoveStore";
import { toast } from "@/ui/toast";
import { useT } from "@/lib/i18n";
import { FolderPickerEmpty } from "@/files/FolderPickerEmpty";

const splitIds = (v: string | undefined): string[] => (v ? v.split(",").filter(Boolean) : []);

/**
 * Destination picker for a move/copy.
 *
 * One item: `fileId` or `folderId`, with `twinIds` naming the Live Photo video
 * of a still. A folder can only be moved (there's no copy-folder endpoint), and
 * the server refuses to move a folder into itself - so the row for the folder
 * being moved is dropped rather than offering a tap that can only fail. Its
 * subtree is still reachable; the server rejects that too and its message is
 * what gets shown.
 *
 * A selection: `fileIds` and `folderIds` (comma-joined), plus `twinIds` for
 * the Live Photo videos that travel with selected stills and `twinOf` for the
 * still of each, in the same order. Every selected folder is dropped from the
 * list for the same reason, and the move runs the same bulk move the
 * drag-and-drop confirm runs. `moveToken` names the browser's selection: once
 * anything moved it is recorded in useSelectionMoves, and that browser leaves
 * selection mode.
 *
 * `workspaceId` is the workspace all of that is in, and its folders are the
 * ones shown. It is not always the open one: a notification, a link and the
 * offline list open files of any workspace. The server reads "no folder" as
 * the top of the file's own workspace, so with another workspace's folders on
 * screen "Move here" would put it somewhere the screen never named.
 */
export default function PickDestination() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{
    fileId?: string;
    folderId?: string;
    fileIds?: string;
    folderIds?: string;
    twinIds?: string;
    twinOf?: string;
    workspaceId?: string;
    moveToken?: string;
    mode: "move" | "copy";
  }>();
  const { fileId, folderId: movingFolderId, mode } = params;
  const selection = params.fileIds !== undefined || params.folderIds !== undefined
    ? { fileIds: splitIds(params.fileIds), folderIds: splitIds(params.folderIds) }
    : null;
  const twinIds = splitIds(params.twinIds);
  const workspaces = useWorkspaces();
  const openId = useWorkspaceStore((s) => s.activeId) ?? workspaces.data?.[0]?.id ?? null;
  // A file opened from a row that does not say where it is: its own record does.
  const record = useFile(params.workspaceId || !fileId ? "" : fileId);
  const workspaceId = params.workspaceId || (fileId ? record.data?.workspace_id : openId) || null;
  const elsewhere = workspaceId !== openId ? workspaces.data?.find((w) => w.id === workspaceId)?.name : undefined;
  const [folderId, setFolderId] = useState<string | null>(null);
  const q = useFileList(workspaceId, folderId, "all", "name_asc");
  const mut = useFileMutations();
  const [bulkBusy, setBulkBusy] = useState(false);
  const excluded = new Set(selection ? selection.folderIds : movingFolderId ? [movingFolderId] : []);
  const folders = (q.data?.pages ?? []).flatMap((p) => p.folders).filter((f) => !excluded.has(f.id));

  const isFolder = !!movingFolderId;
  const applyHere = async () => {
    if (selection) {
      setBulkBusy(true);
      try {
        const stills = splitIds(params.twinOf);
        const outcome = await moveItems(selection, folderId, twinIds.map((id, i) => ({ id, still: stills[i] })));
        await markFilesChanged(queryClient);
        const { message, kind } = describeMoveOutcome(outcome, t);
        toast(message, kind);
        // Intentional: selection ends when ANY item moved, even if others failed
        // (the toast names the failures). Keeping a half-stale selection alive
        // would tick rows that are no longer in the folder.
        if (outcome.ok > 0) {
          if (params.moveToken) useSelectionMoves.getState().markMoved(params.moveToken);
          router.back();
        }
      } finally {
        setBulkBusy(false);
      }
      return;
    }
    try {
      // A video that stayed behind, and why.
      let left: string | null = null;
      if (isFolder) await mut.moveFolder.mutateAsync({ id: movingFolderId as string, parentId: folderId });
      else if (mode === "copy") {
        const { twinLeft, reason } = await mut.copy.mutateAsync({ id: fileId as string, folderId: folderId ?? undefined, twinId: twinIds[0] });
        if (twinLeft) left = withReason(t("files.error.thePhotoWasCopiedButItsVideoCouldNotBe"), reason);
      } else {
        const outcome = await mut.move.mutateAsync({ id: fileId as string, folderId, twinId: twinIds[0] });
        if (outcome.videosLeft > 0) left = describeMoveOutcome(outcome, t).message;
      }
      if (left) toast(left, "error");
      else toast(mode === "copy" ? t("common.status.copied") : t("files.status.moved"));
      router.back();
    } catch {
      // useFileMutations' onError has already shown the server's message (e.g. "Cannot move
      // a folder into its own subfolder" - the server owns that check). Swallow here purely
      // so the success toast and back() are skipped.
    }
  };

  const busy = bulkBusy || (isFolder ? mut.moveFolder.isPending : mode === "copy" ? mut.copy.isPending : mut.move.isPending);

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: mode === "copy" ? t("files.heading.copyTo") : t("files.heading.moveTo") }} />
      {elsewhere ? <Text numberOfLines={1} className="border-b border-border px-5 py-3 text-sm text-muted-foreground">{elsewhere}</Text> : null}
      <FlatList
        data={folders}
        keyExtractor={(f) => f.id}
        renderItem={({ item }) => <FolderRow folder={item} onPress={() => setFolderId(item.id)} />}
        ListEmptyComponent={<FolderPickerEmpty query={workspaceId ? q : record} />}
      />
      <View className="p-4">
        <Button
          title={mode === "copy" ? t("files.action.copyHere") : t("files.action.moveHere")}
          onPress={applyHere}
          disabled={!workspaceId}
          loading={busy}
          testID="apply-destination"
        />
      </View>
    </SafeAreaView>
  );
}
