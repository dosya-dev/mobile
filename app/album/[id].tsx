// /album/[id]: one album. Its photos in the timeline grid (pointers plus
// whatever lives in the album's own folder), "Add photos" from the Photos
// timeline, removal (photos in the album's folder get the move-or-trash
// prompt, see useRemoveFromAlbum) and who can see it.
//
// Upload into the album's folder is not offered here yet: the phone's upload
// flow does not take a target folder id. "Add photos" points at photos that
// are already in dosya.
import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams } from "expo-router";
import { ApiError } from "@/api/errors";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { IconButton } from "@/ui/IconButton";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { LibraryItem, LibraryScope } from "@/library/api";
import { canAddToAlbum, canEditAlbum } from "@/album/api";
import { useAlbum } from "@/album/hooks";
import { useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { useRemoveFromAlbum } from "@/album/useRemoveFromAlbum";
import { AddPhotosSheet } from "@/album/components/AddPhotosSheet";
import { MembersSheet } from "@/album/components/MembersSheet";
import { AlbumEmpty, SelectionBar, TimelineGrid, useSelection } from "@/album/components/TimelineGrid";

export default function AlbumDetailScreen() {
  const t = useT();
  const { tokens } = useColorTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const albumId = id ?? "";
  const { wsId, workspace } = useAlbumWorkspace();
  const q = useAlbum(wsId, albumId);
  const scope = useMemo<LibraryScope>(() => ({ albumId }), [albumId]);
  const sel = useSelection();
  // The rows the grid has loaded: a Live Photo still's twin goes with it on move or trash.
  const loaded = useRef<readonly LibraryItem[]>([]);
  const remove = useRemoveFromAlbum(wsId, albumId, () => loaded.current);
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);

  const detail = q.data;
  const title = detail?.album.title ?? t("album.label.album");
  const editor = detail ? canEditAlbum(detail.access) : false;
  const contributor = detail ? canAddToAlbum(detail.access) : false;
  const isPrivate = !!detail && detail.members.length === 0;

  let body;
  if (!wsId || q.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="album-detail-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (q.isError || !detail) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
    body = gone ? (
      <AlbumEmpty testID="album-gone" icon="images-outline" title={t("album.empty.thisAlbumIsGoneOrNotSharedWithYou")} />
    ) : (
      <AlbumEmpty testID="album-detail-error" icon="alert-circle-outline" title={t("album.error.weCouldNotLoadThis")}>
        <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void q.refetch()} />
      </AlbumEmpty>
    );
  } else {
    body = (
      <>
        <View className="px-4 pb-2 pt-3">
          {detail.album.description ? (
            <Text className="mb-1.5 text-sm leading-5 text-foreground">{detail.album.description}</Text>
          ) : null}
          <View className="flex-row items-center gap-1.5">
            <Icon name={isPrivate ? "lock-closed-outline" : "people-outline"} size={14} color={tokens.mutedForeground} />
            <Text testID="album-privacy" className="text-xs text-muted-foreground">
              {isPrivate ? t("album.label.onlyYouSeeThisAlbum") : t("album.label.shared")}
            </Text>
          </View>
          {!sel.selecting && (contributor || editor) ? (
            <View className="mt-3 flex-row gap-2">
              {contributor ? (
                <Pressable
                  testID="album-add-photos"
                  accessibilityRole="button"
                  onPress={() => setAdding(true)}
                  className="h-10 flex-row items-center gap-1.5 rounded-full bg-primary px-4"
                >
                  <Icon name="add" size={18} color={tokens.primaryForeground} />
                  <Text className="text-[14px] text-primary-foreground" style={{ fontFamily: fonts.medium }}>{t("album.action.addPhotos")}</Text>
                </Pressable>
              ) : null}
              {editor ? (
                <Pressable testID="album-select" accessibilityRole="button" onPress={sel.start} className="h-10 flex-row items-center rounded-full border border-border px-4">
                  <Text className="text-[14px] text-foreground" style={{ fontFamily: fonts.medium }}>{t("files.action.select")}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
        <TimelineGrid
          wsId={wsId}
          scope={scope}
          kind="media"
          onLoadedFiles={(files) => { loaded.current = files; }}
          selecting={sel.selecting}
          selected={sel.selected}
          onToggle={sel.toggle}
          viewerTitle={detail.album.title}
          empty={
            <AlbumEmpty testID="album-detail-empty" icon="images-outline" title={t("album.empty.thisAlbumIsEmpty")} description={t("album.description.gatherPhotosFromAnyFolderTheyStayWhereTheyAre")} />
          }
        />
        {sel.selecting ? (
          <SelectionBar
            count={sel.ids.length}
            onCancel={sel.stop}
            actions={[{ id: "remove", label: t("album.action.removeFromAlbum"), icon: "remove", destructive: true, onPress: () => remove(sel.ids, sel.stop) }]}
          />
        ) : null}
      </>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen
        options={{
          headerShown: true,
          title,
          headerRight: editor
            ? () => (
              <IconButton
                testID="album-share"
                accessibilityLabel={t("album.heading.whoCanSeeIt")}
                icon="person-add-outline"
                color={tokens.foreground}
                onPress={() => setSharing(true)}
              />
            )
            : undefined,
        }}
      />
      {body}
      {detail && wsId ? (
        <>
          <AddPhotosSheet visible={adding} wsId={wsId} albumId={albumId} albumTitle={detail.album.title} onClose={() => setAdding(false)} />
          <MembersSheet
            visible={sharing}
            wsId={wsId}
            workspaceName={workspace?.name ?? ""}
            albumId={albumId}
            ownerId={detail.album.created_by}
            members={detail.members}
            onClose={() => setSharing(false)}
          />
        </>
      ) : null}
    </SafeAreaView>
  );
}
