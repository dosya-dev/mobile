import { memo } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import type { LibrarySong } from "../api";
import { isPlayableTrack, librarySongToTrack } from "../tracks";
import { ListCover, artworkHint } from "./ListCover";

/** One library song: the tagged title (or file name), artist and album; a tap plays from here (greyed out when this phone can't play it). */
export const SongRow = memo(function SongRow({ song, onPress }: { song: LibrarySong; onPress: () => void }) {
  const t = useT();
  const title = song.title || song.name.replace(/\.[^.]+$/, "");
  const sub = [song.artist || song.album_artist || "", song.album || ""].filter(Boolean).join(" · ");
  // A format this phone can't decode stays listed, greyed out; a tap says so.
  const canPlay = isPlayableTrack(librarySongToTrack(song));
  return (
    <Pressable testID={`music-song-${song.file_id}`} accessibilityRole="button" accessibilityLabel={t("music.accessibility.playSongTitle", { title })} onPress={onPress} className="min-h-[56px] flex-row items-center gap-3 px-4 py-1.5" style={({ pressed }) => ({ opacity: canPlay ? (pressed ? 0.7 : 1) : 0.4 })}>
      <ListCover fileIds={[song.file_id]} size={44} radius={8} hasArtwork={artworkHint(song)} />
      <View className="min-w-0 flex-1">
        <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
        {sub ? <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>{sub}</Text> : null}
      </View>
    </Pressable>
  );
});
