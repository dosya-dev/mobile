// /music/albums/[key]: one album read from song tags (the library's songs for that album key, in disc/track order).
import { useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useT } from "@/lib/i18n";
import { useMusicLibrary } from "@/music/hooks";
import { useMusicState, useMusicWorkspace } from "@/music/useMusicEnabled";
import type { LibrarySong } from "@/music/api";
import { MusicEmpty } from "@/music/components/MusicEmpty";
import { SongList } from "@/music/components/SongList";

export default function TagAlbumScreen() {
  const t = useT();
  const { key } = useLocalSearchParams<{ key: string }>();
  const state = useMusicState();
  const wsId = useMusicWorkspace();
  const first = useMusicLibrary(wsId, "songs", { album: key, enabled: state === "on" });
  const songs = useMemo(() => first.data?.pages.flatMap((p) => p.items as LibrarySong[]) ?? [], [first.data]);
  const title = songs[0]?.album || t("music.label.unknownAlbum");
  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title }} />
      {state === "loading" ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>
      ) : state === "off" || !wsId ? (
        <MusicEmpty testID="music-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />
      ) : (
        <SongList wsId={wsId} params={{ album: key }} sourceName={title} emptyTitle={t("music.empty.albumNotFound")} emptyBody={t("music.description.theSongsMayHaveNewTagsOrWereDeleted")} />
      )}
    </SafeAreaView>
  );
}
