import { useCallback, useMemo, type ReactElement } from "react";
import { ActivityIndicator, FlatList, RefreshControl, View } from "react-native";
import { useT } from "@/lib/i18n";
import { usePullRefresh } from "@/lib/usePullRefresh";
import { useColorTheme } from "@/theme/useColorTheme";
import { playMusicQueue } from "@/player/controller";
import { isMusicNotEnabled, type LibraryParams, type LibrarySong } from "../api";
import { useMusicLibrary } from "../hooks";
import { librarySongToTrack } from "../tracks";
import { MusicEmpty } from "./MusicEmpty";
import { SongRow } from "./SongRow";

/**
 * The library's songs, 500 at a time (the next page loads near the end). A tap
 * plays every song loaded so far from the tapped one.
 */
export function SongList({
  wsId, params, sourceName, header, emptyTitle, emptyBody,
}: {
  wsId: string;
  params: Omit<LibraryParams, "view" | "cursor" | "limit">;
  sourceName: string;
  header?: ReactElement | null;
  emptyTitle: string;
  /** The line under the empty heading. */
  emptyBody?: string;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const lib = useMusicLibrary(wsId, "songs", params);
  const pull = usePullRefresh(() => lib.refetch());
  const songs = useMemo(() => lib.data?.pages.flatMap((p) => p.items as LibrarySong[]) ?? [], [lib.data]);
  const tracks = useMemo(() => songs.map(librarySongToTrack), [songs]);

  const play = useCallback((id: string) => { void playMusicQueue(tracks, id, sourceName); }, [tracks, sourceName]);

  if (lib.isError && isMusicNotEnabled(lib.error)) {
    return <MusicEmpty testID="music-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />;
  }
  if (lib.isLoading) {
    return <View className="flex-1 items-center justify-center"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>;
  }
  if (lib.isError) {
    return (
      <MusicEmpty
        testID="music-songs-error"
        icon="alert-circle-outline"
        title={t("music.error.weCouldntLoadYourSongs")}
        description={t("music.description.yourSongsAreStillHere")}
        onRetry={() => void lib.refetch()}
      />
    );
  }
  return (
    <FlatList
      testID="music-songs"
      data={songs}
      keyExtractor={(s) => s.file_id}
      renderItem={({ item }) => <SongRow song={item} onPress={() => play(item.file_id)} />}
      ListHeaderComponent={header}
      ListEmptyComponent={<MusicEmpty testID="music-songs-empty" compact={!!header} title={emptyTitle} description={emptyBody} />}
      ListFooterComponent={lib.isFetchingNextPage ? <ActivityIndicator className="py-4" /> : null}
      onEndReached={() => { if (lib.hasNextPage && !lib.isFetchingNextPage) void lib.fetchNextPage(); }}
      onEndReachedThreshold={0.6}
      contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
    />
  );
}
