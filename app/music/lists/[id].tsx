// /music/lists/[id]: one playlist or music album. A playlist has a quilt cover
// header with Play and Shuffle; an album has a big cover with artist, year,
// genre and track count and a numbered track list. What the caller may do
// follows `list.access`: viewers only listen; contributors add songs; editors
// also reorder (row menu Move up / Move down), remove and edit the details; only
// the owner deletes. No drag library ships in the app, so the row menu is the
// only way to reorder.
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { ActionSheet, type SheetAction } from "@/ui/ActionSheet";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { usePullRefresh } from "@/lib/usePullRefresh";
import { playMusicQueue, toggleShuffle } from "@/player/controller";
import { isMusicNotEnabled, ListFullError, StaleOrderError, type MusicItem } from "@/music/api";
import { musicRootKey, useMusicItems, useMusicList, useMusicMutations, useRereadMusicMembers } from "@/music/hooks";
import { useMusicState, useMusicWorkspace } from "@/music/useMusicEnabled";
import { isPlayableTrack, musicItemToTrack } from "@/music/tracks";
import { AddSongsSheet } from "@/music/components/AddSongsSheet";
import { ListCover, artworkHint } from "@/music/components/ListCover";
import { ListFormSheet } from "@/music/components/ListFormSheet";
import { ListHeader } from "@/music/components/ListHeader";
import { MusicEmpty } from "@/music/components/MusicEmpty";
import { ApiError } from "@/api/errors";
import { EmptyState, ErrorState } from "@/ui/EmptyState";
import { MembersSheet } from "@/sharing/MembersSheet";
import { SettingsRow } from "@/ui/SettingsRow";
import { formatBytes } from "@/files/format";
import { removeListOffline, saveListOffline, useListOfflineStatus, useMusicListPins } from "@/music/offline";
import { useWorkspaces } from "@/files/hooks";

export default function MusicListScreen() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const qc = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useMusicState();
  const wsId = useMusicWorkspace();
  const enabled = state === "on" ? wsId : null;
  const detail = useMusicList(enabled, id);
  const items = useMusicItems(enabled, id);
  const m = useMusicMutations(wsId);
  const workspaces = useWorkspaces();
  const workspaceName = workspaces.data?.find((w) => w.id === wsId)?.name ?? "";
  const pull = usePullRefresh(async () => { await Promise.all([detail.refetch(), items.refetch()]); });

  const [menuFor, setMenuFor] = useState<MusicItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [folderChoice, setFolderChoice] = useState(false);
  const [sharing, setSharing] = useState(false);
  const rereadMembers = useRereadMusicMembers(enabled, id, sharing);

  const list = detail.data?.list;
  const songs = useMemo(() => items.data?.items ?? [], [items.data]);
  const tracks = useMemo(() => songs.map((s) => musicItemToTrack(s, id)), [songs, id]);
  // Songs the caller cannot open are not listed; the server keeps their slots and
  // reorders the visible ones, so the PUT carries exactly the ids shown here.
  const hidden = items.data?.hiddenCount ?? 0;
  const existing = useMemo(() => new Set(songs.map((s) => s.file_id)), [songs]);

  const access = list?.access ?? "viewer";
  const canAdd = access === "owner" || access === "editor" || access === "contributor";
  const canEdit = access === "owner" || access === "editor";
  const isOwner = access === "owner";
  const isAlbum = list?.kind === "album";
  const playable = tracks.some(isPlayableTrack);

  // Save offline: on while this list holds songs offline (music_list_pins).
  // Songs the list does not hold while on - a failed pin, or a song added
  // since - are what Retry pins.
  const listPins = useMusicListPins();
  const held = useMemo(() => new Set(listPins[id] ?? []), [listPins, id]);
  const offline = useListOfflineStatus(songs);
  const [offlineBusy, setOfflineBusy] = useState(false);
  const [offlineWanted, setOfflineWanted] = useState<boolean | null>(null);
  // Songs the last save was refused (restricted): Retry cannot help them.
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  const offlineOn = offlineWanted ?? held.size > 0;
  const missing = offlineOn && !offlineBusy ? songs.filter((s) => !held.has(s.file_id)) : [];
  const cannotSave = missing.filter((s) => refused.has(s.file_id)).length;
  const notHeld = missing.length - cannotSave;
  const saveOffline = async () => {
    if (!wsId) return;
    setOfflineBusy(true);
    let keepOn = false;
    try {
      const r = await saveListOffline(wsId, { id }, songs);
      setRefused(new Set(r.failures.filter((f) => f.reason === "restricted").map((f) => f.fileId)));
      // Nothing saved at all: the switch stays on with the error line and
      // Retry, instead of silently flipping back off.
      keepOn = r.saved === 0 && r.failed > 0;
    } finally {
      setOfflineBusy(false);
      setOfflineWanted(keepOn ? true : null);
    }
  };
  const setOffline = async (on: boolean) => {
    setOfflineWanted(on);
    if (on) return saveOffline();
    setOfflineBusy(true);
    setRefused(new Set());
    try {
      await removeListOffline(id, songs);
    } finally {
      setOfflineBusy(false);
      setOfflineWanted(null);
    }
  };

  const fail = useCallback((e: unknown) => toast(e instanceof Error && !(e instanceof StaleOrderError) ? e.message : t("common.error.somethingWentWrong"), "error"), [t]);

  const play = (startId?: string) => {
    const first = tracks.find(isPlayableTrack);
    const start = startId ?? first?.fileId;
    if (start) void playMusicQueue(tracks, start, list?.title ?? "");
  };
  const shuffle = async () => {
    const ok = tracks.filter(isPlayableTrack);
    if (ok.length === 0) return;
    const start = ok[Math.floor(Math.random() * ok.length)].fileId;
    if (await playMusicQueue(tracks, start, list?.title ?? "")) await toggleShuffle();
  };

  const move = (from: number, to: number) => {
    const ids = songs.map((s) => s.file_id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    m.reorder.mutate({ id, fileIds: ids }, {
      onError: (e) => {
        if (e instanceof StaleOrderError) {
          void qc.invalidateQueries({ queryKey: musicRootKey(wsId) });
          void items.refetch();
          toast(t("music.status.playlistChanged"), "error");
        } else fail(e);
      },
    });
  };

  const addSongs = (fileIds: string[]) => {
    m.add.mutate({ id, fileIds }, {
      onSuccess: (n) => { setAdding(false); toast(t("music.status.addedCountSongs", { count: n })); },
      onError: (e) => {
        if (e instanceof ListFullError) toast(t("music.error.playlistIsFull"), "error");
        else fail(e);
      },
    });
  };

  const del = (keepFolder: boolean) => {
    // The list is gone, so nothing will ever turn its Save offline off: let its
    // offline songs go now (songs pinned from Files or held by another list stay).
    m.remove.mutate({ id, keepFolder }, {
      onSuccess: async () => {
        try {
          await removeListOffline(id, songs);
        } catch {
          // Best effort: the list is deleted either way.
        }
        router.back();
      },
      onError: fail,
    });
  };

  const menuActions = (item: MusicItem): SheetAction[] => {
    const i = songs.findIndex((s) => s.file_id === item.file_id);
    const out: SheetAction[] = [];
    if (i > 0) out.push({ label: t("music.action.moveUp"), icon: "chevron-up", onPress: () => move(i, i - 1) });
    if (i >= 0 && i < songs.length - 1) out.push({ label: t("music.action.moveDown"), icon: "chevron-down", onPress: () => move(i, i + 1) });
    out.push({
      label: isAlbum ? t("common.remove") : t("music.action.removeFromPlaylist"),
      icon: "trash-outline",
      destructive: true,
      onPress: () => m.removeItems.mutate({ id, fileIds: [item.file_id] }, { onError: fail }),
    });
    return out;
  };

  const titleOf = (s: MusicItem) => s.meta?.title || s.name.replace(/\.[^.]+$/, "");

  const body = () => {
    if (state === "loading" || detail.isLoading) return <View className="flex-1 items-center justify-center"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>;
    if (state === "off" || !wsId || isMusicNotEnabled(detail.error)) return <MusicEmpty testID="music-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />;
    // A 404 or 403 (or an answer without the list) is a missing playlist; any other failure is a failed load with a retry.
    const notFound = !detail.isError || (detail.error instanceof ApiError && (detail.error.status === 404 || detail.error.status === 403));
    if (detail.isError && !notFound) {
      return <MusicEmpty testID="music-list-detail-error" icon="alert-circle-outline" title={t("common.error.weCouldntLoadThis")} description={t("music.description.thePlaylistAndItsSongsAreStillHere")} onRetry={() => void detail.refetch()} />;
    }
    if (detail.isError || !list) {
      return <MusicEmpty testID="music-list-missing" icon="list-outline" title={t("music.empty.playlistNotFound")} description={t("shared-links.description.itMayHaveBeenDeletedOrYouMayNotHavePermissionToSeeIt")} />;
    }
    return (
      <FlatList
        testID="music-list-songs"
        data={songs}
        keyExtractor={(s) => s.file_id}
        ListHeaderComponent={
          <View>
            <ListHeader list={list} canPlay={playable} onPlay={() => play()} onShuffle={() => void shuffle()} onShare={isOwner ? () => setSharing(true) : undefined} />
            {canAdd || canEdit || isOwner ? (
              <View className="flex-row flex-wrap items-center justify-center gap-2 px-4 pb-2">
                {canAdd ? (
                  <Pressable testID="music-add-songs" accessibilityRole="button" onPress={() => setAdding(true)} className="min-h-[44px] flex-row items-center gap-1 rounded-full px-3">
                    <Icon name="add" size={20} color={tokens.primaryText} />
                    <Text style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("music.action.addSongs")}</Text>
                  </Pressable>
                ) : null}
                {canEdit ? (
                  <Pressable testID="music-edit-list" accessibilityRole="button" onPress={() => setEditing(true)} className="min-h-[44px] flex-row items-center gap-1 rounded-full px-3">
                    <Icon name="create-outline" size={18} color={tokens.primaryText} />
                    <Text style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{isAlbum ? t("music.action.editAlbum") : t("common.edit")}</Text>
                  </Pressable>
                ) : null}
                {isOwner ? (
                  <Pressable testID="music-delete-list" accessibilityRole="button" onPress={() => setConfirmDelete(true)} className="min-h-[44px] flex-row items-center gap-1 rounded-full px-3">
                    <Icon name="trash-outline" size={18} color={tokens.destructive} />
                    <Text style={{ color: tokens.destructive, fontFamily: fonts.medium }}>{isAlbum ? t("music.action.deleteAlbum") : t("music.action.deletePlaylist")}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {songs.length > 0 ? (
              <View testID="music-offline">
                <SettingsRow
                  testID="music-offline-row"
                  icon="arrow-down-circle"
                  label={t("music.label.saveOffline")}
                  description={t("music.label.savedOfTotalOnThisPhoneSize", { saved: offline.saved, total: offline.total, size: formatBytes(offline.bytes) })}
                  toggle={{ testID: "music-offline-switch", value: offlineOn, disabled: offlineBusy || !wsId, onValueChange: (v) => void setOffline(v) }}
                />
                {notHeld > 0 ? (
                  <View className="flex-row items-center gap-2 px-4 pb-2">
                    <Text testID="music-offline-failed" className="flex-1 text-[13px] text-muted-foreground">{t("music.status.countSongsNotSaved", { count: notHeld })}</Text>
                    <Pressable testID="music-offline-retry" accessibilityRole="button" onPress={() => void saveOffline()} className="min-h-[44px] justify-center px-3">
                      <Text style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.retry")}</Text>
                    </Pressable>
                  </View>
                ) : null}
                {cannotSave > 0 ? (
                  <Text testID="music-offline-refused" className="px-4 pb-2 text-[13px] text-muted-foreground">{t("music.status.countSongsCannotBeSaved", { count: cannotSave })}</Text>
                ) : null}
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item, index }) => {
          const title = titleOf(item);
          const sub = item.meta?.artist || item.meta?.album_artist || "";
          // Formats this phone can't decode stay listed but greyed out; a tap
          // says so instead of starting another song.
          const canPlay = tracks[index] ? isPlayableTrack(tracks[index]) : true;
          return (
            <View testID={canPlay ? undefined : `music-item-unplayable-${item.file_id}`} className="min-h-[56px] flex-row items-center" style={canPlay ? undefined : { opacity: 0.4 }}>
              <Pressable testID={`music-item-${item.file_id}`} accessibilityRole="button" accessibilityLabel={t("music.accessibility.playSongTitle", { title })} onPress={() => play(item.file_id)} className="min-h-[56px] min-w-0 flex-1 flex-row items-center gap-3 px-4 py-1.5">
                {/* An album keeps its track numbers, and every song shows its own
                    cover too: albums people build mix songs with different art. */}
                {isAlbum ? (
                  <Text className="w-6 text-center text-[14px] text-muted-foreground">{index + 1}</Text>
                ) : null}
                <ListCover fileIds={[item.file_id]} size={44} radius={8} hasArtwork={artworkHint(item.meta)} />
                <View className="min-w-0 flex-1">
                  <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
                  {sub ? <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>{sub}</Text> : null}
                </View>
              </Pressable>
              {canEdit ? (
                <Pressable testID={`music-song-menu-${item.file_id}`} accessibilityRole="button" accessibilityLabel={t("music.accessibility.songActionsTitle", { title })} onPress={() => setMenuFor(item)} hitSlop={4} className="h-11 w-11 items-center justify-center">
                  <Icon name="ellipsis-horizontal" size={20} color={tokens.mutedForeground} />
                </Pressable>
              ) : null}
            </View>
          );
        }}
        ListFooterComponent={hidden > 0 ? <Text testID="music-hidden-songs" className="px-4 pt-3 text-[12px] text-muted-foreground">{t("music.label.countHiddenSongs", { count: hidden })}</Text> : null}
        ListEmptyComponent={items.isError ? (
          // The songs failed to load, not "no songs": say so and offer a retry.
          <ErrorState
            compact
            testID="music-list-error"
            icon="musical-notes"
            title={t("music.error.weCouldntLoadTheseSongs")}
            body={t("music.description.thePlaylistAndItsSongsAreStillHere")}
            onRetry={() => void items.refetch()}
          />
        ) : items.isLoading ? null : (
          <EmptyState
            compact
            testID="music-list-empty"
            icon="musical-notes"
            cards="rows"
            title={t("music.empty.noSongsInList")}
            body={t("music.description.songsYouAddToThisPlaylistShowUpHere")}
            primary={canAdd ? { label: t("music.action.addSongs"), onPress: () => setAdding(true) } : undefined}
          />
        )}
        contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
      />
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: list?.title ?? "" }} />
      {body()}
      {list && wsId ? (
        <>
          <AddSongsSheet visible={adding} wsId={wsId} existingIds={existing} busy={m.add.isPending} onClose={() => setAdding(false)} onAdd={addSongs} />
          <ListFormSheet visible={editing} mode="edit" list={list} wsId={wsId} onClose={() => setEditing(false)} />
          {isOwner ? (
            <MembersSheet
              visible={sharing}
              wsId={wsId}
              workspaceName={workspaceName}
              ownerId={list.created_by}
              members={detail.data?.members ?? []}
              title={t("music.heading.shareTitle", { title: list.title })}
              footnote={t("music.description.songsSomeoneCantOpenInFilesStayHidden")}
              full="music.description.sharingFull"
              countLabel={(count) => t("music.label.countCanListen", { count })}
              roles={[
                { value: "viewer", label: t("music.label.canListen") },
                { value: "contributor", label: t("music.label.canAddSongs") },
                { value: "editor", label: t("music.label.canEdit") },
              ]}
              onSave={async (members, base) => { await m.setMembers.mutateAsync({ id, members, base }); }}
              onReread={rereadMembers}
              onClose={() => setSharing(false)}
            />
          ) : null}
          <ActionSheet visible={menuFor !== null} onClose={() => setMenuFor(null)} actions={menuFor ? menuActions(menuFor) : []} />
          <ConfirmDialog
            visible={confirmDelete}
            title={t("common.heading.areYouSure")}
            message={t(isAlbum ? "music.description.youAreDeletingTheAlbumTitle" : "music.description.youAreDeletingThePlaylistTitle", { title: list.title })}
            confirmLabel={isAlbum ? t("music.action.deleteAlbum") : t("music.action.deletePlaylist")}
            destructive
            onCancel={() => setConfirmDelete(false)}
            onConfirm={() => {
              setConfirmDelete(false);
              if (isAlbum) setFolderChoice(true);
              else del(false);
            }}
          />
          <ActionSheet
            visible={folderChoice}
            onClose={() => setFolderChoice(false)}
            actions={[
              { label: t("music.action.deleteAlbumKeepFolder"), icon: "trash-outline", onPress: () => del(true) },
              { label: t("music.action.deleteAlbumAndFolder"), icon: "trash-outline", destructive: true, onPress: () => del(false) },
            ]}
          />
        </>
      ) : null}
    </SafeAreaView>
  );
}
