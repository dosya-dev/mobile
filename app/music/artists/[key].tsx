// /music/artists/[key]: one artist read from song tags: their albums, then every song (a tap plays from there).
import { useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import { useMusicLibrary } from "@/music/hooks";
import { useMusicState, useMusicWorkspace } from "@/music/useMusicEnabled";
import type { LibrarySong, TagAlbum } from "@/music/api";
import { ListRow } from "@/music/components/ListRow";
import { MusicEmpty } from "@/music/components/MusicEmpty";
import { SongList } from "@/music/components/SongList";

export default function ArtistScreen() {
  const t = useT();
  const router = useRouter();
  const { key } = useLocalSearchParams<{ key: string }>();
  const state = useMusicState();
  const wsId = useMusicWorkspace();
  const on = state === "on";
  const albums = useMusicLibrary(wsId, "albums", { artist: key, enabled: on });
  const songsQ = useMusicLibrary(wsId, "songs", { artist: key, enabled: on });
  const tagAlbums = useMemo(() => albums.data?.pages.flatMap((p) => p.items as TagAlbum[]) ?? [], [albums.data]);
  const firstSong = songsQ.data?.pages[0]?.items[0] as LibrarySong | undefined;
  const name = tagAlbums[0]?.artist || firstSong?.artist || t("music.label.unknownArtist");

  const header = tagAlbums.length > 0 ? (
    <View testID="music-artist-albums">
      <Text className="px-4 pb-1 pt-4 text-[13px] uppercase text-muted-foreground" style={{ fontFamily: fonts.medium }} accessibilityRole="header">{t("music.label.albums")}</Text>
      {tagAlbums.map((a) => (
        <ListRow
          key={a.key}
          testID={`music-tag-album-${a.key}`}
          coverIds={[a.cover_file_id]}
          title={a.album || t("music.label.unknownAlbum")}
          subtitle={[a.year ? String(a.year) : "", t("music.label.countSongs", { count: a.song_count })].filter(Boolean).join(" · ")}
          onPress={() => router.push({ pathname: "/music/albums/[key]", params: { key: a.key } })}
        />
      ))}
      <Text className="px-4 pb-1 pt-4 text-[13px] uppercase text-muted-foreground" style={{ fontFamily: fonts.medium }} accessibilityRole="header">{t("music.label.songs")}</Text>
    </View>
  ) : null;

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: name }} />
      {state === "loading" ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>
      ) : state === "off" || !wsId ? (
        <MusicEmpty testID="music-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />
      ) : (
        <SongList wsId={wsId} params={{ artist: key }} sourceName={name} header={header} emptyTitle={t("music.empty.artistNotFound")} emptyBody={t("music.description.theSongsMayHaveNewTagsOrWereDeleted")} />
      )}
    </SafeAreaView>
  );
}
