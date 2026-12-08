import { Pressable, View } from "react-native";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { MusicList } from "../api";
import { ListCover } from "./ListCover";
import { songsAndDuration } from "./format";

/**
 * The top of a playlist or music album page. A playlist gets a quilt cover, its
 * song count and time, Play, Shuffle and (when `onShare` is given) Share. An
 * album gets a big single cover with artist, year, genre and track count.
 */
export function ListHeader({
  list, canPlay, onPlay, onShuffle, onShare,
}: {
  list: MusicList;
  canPlay: boolean;
  onPlay: () => void;
  onShuffle: () => void;
  onShare?: () => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const isAlbum = list.kind === "album";
  const year = list.release_date ? list.release_date.slice(0, 4) : "";
  const albumCover = list.cover_file_id ?? list.cover_file_ids[0];
  const meta = isAlbum
    ? [list.artist, year, list.genre].filter(Boolean).join(" · ")
    : songsAndDuration(t, list.song_count, list.duration_ms);
  return (
    <View className="items-center px-4 pb-3 pt-2" testID={isAlbum ? "music-header-album" : "music-header-playlist"}>
      <ListCover fileIds={isAlbum ? (albumCover ? [albumCover] : []) : list.cover_file_ids} size={isAlbum ? 220 : 180} radius={isAlbum ? 14 : 12} />
      <Text className="mt-3 text-center text-[22px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{list.title}</Text>
      {meta ? <Text className="mt-0.5 text-center text-[14px] text-muted-foreground">{meta}</Text> : null}
      {isAlbum ? <Text className="text-center text-[13px] text-muted-foreground">{songsAndDuration(t, list.song_count, list.duration_ms)}</Text> : null}
      {list.description ? <Text className="mt-1 text-center text-[13px] text-muted-foreground" numberOfLines={3}>{list.description}</Text> : null}
      <View className="mt-3 flex-row items-center gap-3">
        <Pressable testID="music-play" accessibilityRole="button" accessibilityState={{ disabled: !canPlay }} disabled={!canPlay} onPress={onPlay} className="min-h-[44px] flex-row items-center gap-2 rounded-full bg-primary px-5" style={{ opacity: canPlay ? 1 : 0.5 }}>
          <Icon name="play" size={18} color={tokens.primaryForeground} />
          <Text style={{ color: tokens.primaryForeground, fontFamily: fonts.medium }}>{t("music.action.play")}</Text>
        </Pressable>
        <Pressable testID="music-shuffle" accessibilityRole="button" accessibilityState={{ disabled: !canPlay }} disabled={!canPlay} onPress={onShuffle} className="min-h-[44px] flex-row items-center gap-2 rounded-full bg-muted px-5" style={{ opacity: canPlay ? 1 : 0.5 }}>
          <Icon name="shuffle" size={18} color={tokens.foreground} />
          <Text className="text-foreground" style={{ fontFamily: fonts.medium }}>{t("music.action.shuffle")}</Text>
        </Pressable>
        {onShare ? (
          <Pressable testID="music-share" accessibilityRole="button" accessibilityLabel={t("music.accessibility.shareList")} onPress={onShare} className="h-11 w-11 items-center justify-center rounded-full bg-muted">
            <Icon name="share-outline" size={20} color={tokens.foreground} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
