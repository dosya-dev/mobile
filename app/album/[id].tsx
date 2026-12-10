// /album/[id]: one album. Its photos drawn by its kind (src/album/layouts:
// the timeline grid for a Gallery, the route and places for a Trip, the day-by-day captioned page for a Story; pointers
// plus whatever lives in the album's own folder), "Add photos" from the Photos
// timeline, removal (photos in the album's folder get the move-or-trash
// prompt, see useRemoveFromAlbum) and who can see it.
//
// Upload into the album's folder is not offered here yet: the phone's upload
// flow does not take a target folder id. "Add photos" points at photos that
// are already in dosya.
//
// Album share links (B4): the header's ⋯ opens "Share link" (flag on, owner
// or editor, create_share_links; the same rule as web) and "Link activity"
// (flag on, and a link to look at or the right to make one). A live link puts
// "Shared by link" beside the privacy line; a link paused because the album's
// folder is in Trash says so above the photos.
import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ApiError } from "@/api/errors";
import { ActionSheet, type SheetAction } from "@/ui/ActionSheet";
import { Icon } from "@/ui/Icon";
import { IconButton } from "@/ui/IconButton";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { LibraryItem } from "@/library/api";
import { canAddToAlbum, canEditAlbum } from "@/album/api";
import { useAlbum, useAlbumLinks } from "@/album/hooks";
import { useAlbumLinksEnabled, useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { usePermissions } from "@/workspace/usePermissions";
import { AlbumLinkSheet } from "@/album/links/AlbumLinkSheet";
import { Notice } from "@/share/controls";
import { useRemoveFromAlbum } from "@/album/useRemoveFromAlbum";
import { AddPhotosSheet } from "@/album/components/AddPhotosSheet";
import { ChangeKindSheet } from "@/album/components/ChangeKindSheet";
import { MembersSheet } from "@/album/components/MembersSheet";
import { AlbumEmpty, SelectionBar, useSelection } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { LAYOUT_LABEL_KEY, layoutOf } from "@/album/layout";
import { GalleryBody } from "@/album/layouts/GalleryBody";
import { BoardBody } from "@/album/layouts/BoardBody";
import { StoryBody } from "@/album/layouts/StoryBody";
import { TripBody } from "@/album/layouts/TripBody";

export default function AlbumDetailScreen() {
  const t = useT();
  const { tokens } = useColorTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const albumId = id ?? "";
  const { wsId, workspace } = useAlbumWorkspace();
  const q = useAlbum(wsId, albumId);
  const sel = useSelection();
  // The rows the grid has loaded: a Live Photo still's twin goes with it on move or trash.
  const loaded = useRef<readonly LibraryItem[]>([]);
  const onLoadedFiles = useCallback((files: LibraryItem[]) => { loaded.current = files; }, []);
  const remove = useRemoveFromAlbum(wsId, albumId, () => loaded.current);
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [changing, setChanging] = useState(false);
  const [storyCover, setStoryCover] = useState(false);
  const [pastCover, setPastCover] = useState(false);
  const [more, setMore] = useState(false);
  const [linkSheet, setLinkSheet] = useState(false);
  const router = useRouter();
  const { can } = usePermissions();
  const linksOn = useAlbumLinksEnabled();
  const links = useAlbumLinks(wsId, albumId, linksOn && !!q.data);

  const detail = q.data;
  const title = detail?.album.title ?? t("album.label.album");
  const editor = detail ? canEditAlbum(detail.access) : false;
  const contributor = detail ? canAddToAlbum(detail.access) : false;
  const isPrivate = !!detail && detail.members.length === 0;
  const canShareLink = linksOn && editor && can("create_share_links");
  const linkList = links.data ?? [];
  const canSeeActivity = linksOn && !!detail && (canShareLink || linkList.length > 0);
  const liveLinks = linkList.filter((l) => l.live).length;
  const nowSec = Math.floor(Date.now() / 1000);
  const linkPaused = detail?.home_folder.state === "trashed"
    && linkList.some((l) => !l.revoked && (l.expires_at == null || l.expires_at > nowSec));
  // Change kind sits in the menu, named, with the current kind beside it: a
  // bare layout icon in the header next to Share read as two mystery buttons.
  const moreActions: SheetAction[] = [
    ...(editor && detail ? [{ label: t("album.action.changeKind"), icon: "grid-outline" as const, detail: t(LAYOUT_LABEL_KEY[layoutOf(detail.album)]), onPress: () => setChanging(true) }] : []),
    ...(canShareLink ? [{ label: t("album.links.share"), icon: "link-outline" as const, onPress: () => setLinkSheet(true) }] : []),
    ...(canSeeActivity ? [{ label: t("album.links.activity"), icon: "chatbubble-ellipses-outline" as const, onPress: () => router.push({ pathname: "/album/links/[id]", params: { id: albumId } }) }] : []),
  ];

  let body;
  let story = false;
  let coverUnderHeader = false;
  if (!wsId || q.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="album-detail-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (q.isError || !detail) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
    body = gone ? (
      <AlbumEmpty testID="album-gone" icon="images-outline" title={t("album.empty.thisAlbumIsGoneOrNotSharedWithYou")} />
    ) : (
      <ErrorState testID="album-detail-error" icon="images-outline" cards="photos" body={t("album.memories.errorBody")} onRetry={() => void q.refetch()} />
    );
  } else {
    const layout = layoutOf(detail.album);
    story = layout === "story";
    coverUnderHeader = story && storyCover && !pastCover;
    const Body = layout === "trip" ? TripBody : layout === "story" ? StoryBody : layout === "board" ? BoardBody : GalleryBody;
    const info = (
        <View className="px-4 pb-2 pt-3">
          {detail.album.description ? (
            <Text className="mb-1.5 text-sm leading-5 text-foreground">{detail.album.description}</Text>
          ) : null}
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Icon name={isPrivate ? "lock-closed-outline" : "people-outline"} size={14} color={tokens.mutedForeground} />
            <Text testID="album-privacy" className="text-xs text-muted-foreground">
              {isPrivate ? t("album.label.onlyYouSeeThisAlbum") : t("album.label.shared")}
            </Text>
            {liveLinks > 0 ? (
              <>
                <Icon name="link-outline" size={14} color={tokens.mutedForeground} />
                <Text testID="album-link-badge" className="text-xs text-muted-foreground">{t("album.links.badge", { count: liveLinks })}</Text>
              </>
            ) : null}
          </View>
          {linkPaused ? <View className="mt-2"><Notice>{t("album.links.paused")}</Notice></View> : null}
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
    );
    body = (
      <>
        {layout === "story" ? null : info}
        <Body
          wsId={wsId}
          albumId={albumId}
          album={detail.album}
          canEdit={editor}
          onLoadedFiles={onLoadedFiles}
          selecting={sel.selecting}
          selected={sel.selected}
          onToggle={sel.toggle}
          onBeginSelect={editor ? (id) => { sel.start(); sel.toggle(id); } : undefined}
          header={layout === "story" ? info : undefined}
          onCover={layout === "story" ? setStoryCover : undefined}
          onPastCover={layout === "story" ? setPastCover : undefined}
          empty={
            <AlbumEmpty
              testID="album-detail-empty"
              icon="images-outline"
              fill={false}
              title={t("album.empty.thisAlbumIsEmpty")}
              description={t("album.description.gatherPhotosFromAnyFolderTheyStayWhereTheyAre")}
            />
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

  const iconColor = coverUnderHeader ? "#ffffff" : tokens.foreground;
  // Stack.Screen goes through navigation.setOptions, which MERGES with what came
  // before: every state sets every key it changes, or an old value sticks.
  // A Story's header floats over the screen the whole time (flipping
  // headerTransparent would re-layout the list mid-scroll); over the cover it is
  // clear, white and titleless (the cover carries the title), past it the app's
  // solid header. Every other kind gets the normal opaque header.
  const headerLook = coverUnderHeader
    ? { headerStyle: { backgroundColor: "transparent" }, headerTintColor: "#ffffff", headerTitleStyle: { color: "#ffffff", fontFamily: fonts.medium }, title: "" }
    : { headerStyle: { backgroundColor: tokens.card }, headerTintColor: tokens.primaryText, headerTitleStyle: { color: tokens.foreground, fontFamily: fonts.medium }, title };
  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen
        options={{
          headerShown: true,
          headerTransparent: story,
          headerShadowVisible: false,
          ...headerLook,
          headerRight: editor || moreActions.length > 0
            ? () => (
              <View className="flex-row items-center">
                {editor ? (
                  <IconButton
                    testID="album-share"
                    accessibilityLabel={t("album.heading.whoCanSeeIt")}
                    icon="person-add-outline"
                    color={iconColor}
                    onPress={() => setSharing(true)}
                  />
                ) : null}
                {moreActions.length > 0 ? (
                  <IconButton
                    testID="album-more"
                    accessibilityLabel={t("album.memories.more")}
                    icon="ellipsis-horizontal"
                    color={iconColor}
                    onPress={() => setMore(true)}
                  />
                ) : null}
              </View>
            )
            : undefined,
        }}
      />
      {body}
      {detail && wsId ? (
        <>
          <AddPhotosSheet visible={adding} wsId={wsId} albumId={albumId} albumTitle={detail.album.title} onClose={() => setAdding(false)} />
          {editor ? <ChangeKindSheet visible={changing} wsId={wsId} album={detail.album} onClose={() => setChanging(false)} /> : null}
          <MembersSheet
            visible={sharing}
            wsId={wsId}
            workspaceName={workspace?.name ?? ""}
            albumId={albumId}
            ownerId={detail.album.created_by}
            members={detail.members}
            onClose={() => setSharing(false)}
          />
          <ActionSheet visible={more} onClose={() => setMore(false)} actions={moreActions} />
          {canShareLink ? <AlbumLinkSheet visible={linkSheet} wsId={wsId} albumId={albumId} onClose={() => setLinkSheet(false)} /> : null}
        </>
      ) : null}
    </SafeAreaView>
  );
}
