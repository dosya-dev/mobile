import { memo } from "react";
import { Pressable, View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { formatDateWith } from "@/lib/format-locale";
import { getAccessToken } from "@/auth/authStore";
import { fileThumbUrl } from "@/files/fileUrl";
import type { AlbumSummary } from "../api";
import { LAYOUT_LABEL_KEY, layoutOf } from "../layout";

/** "Mar 2024" or "Mar – Jun 2024": the span of the album's photos, empty while it has none. */
export function albumSpan(from: number | null, to: number | null): string {
  if (from == null || to == null) return "";
  const opts: Intl.DateTimeFormatOptions = { month: "short", year: "numeric" };
  const a = formatDateWith(from, opts);
  const b = formatDateWith(to, opts);
  return a === b ? a : `${a} – ${b}`;
}

/** The cover's thumbnail as an image source, with the bearer token read at render. */
export function coverSource(fileId: string) {
  const token = getAccessToken();
  return { uri: fileThumbUrl(fileId, 512), headers: token ? { Authorization: `Bearer ${token}` } : undefined };
}

/**
 * One album in the Albums tab: a square cover, the title, then how many
 * photos and over what span. Shared albums carry a people glyph so a shared
 * one is never mistaken for a private one.
 */
export const AlbumCard = memo(function AlbumCard({ album, onPress }: { album: AlbumSummary; onPress: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const span = albumSpan(album.from, album.to);
  const kind = t(LAYOUT_LABEL_KEY[layoutOf(album)]);
  const count = t("album.label.countPhotos", { count: album.count });
  return (
    <Pressable
      testID={`album-card-${album.id}`}
      accessibilityRole="button"
      accessibilityLabel={[album.title, kind, count, span, album.is_shared ? t("album.label.shared") : ""].filter(Boolean).join(", ")}
      onPress={onPress}
      className="flex-1"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <View className="aspect-square w-full overflow-hidden rounded-2xl bg-muted">
        {album.cover ? (
          <ExpoImage source={coverSource(album.cover.file_id)} style={{ width: "100%", height: "100%" }} contentFit="cover" cachePolicy="disk" recyclingKey={album.cover.file_id} />
        ) : (
          <View className="flex-1 items-center justify-center">
            <Icon name="images-outline" size={30} color={tokens.mutedForeground} />
          </View>
        )}
        <View className="absolute start-2 top-2 rounded-full bg-black/45 px-2 py-0.5">
          <Text testID={`album-kind-${album.id}`} className="text-[11px] text-white" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{kind}</Text>
        </View>
        {album.is_shared ? (
          <View className="absolute end-2 top-2 h-7 w-7 items-center justify-center rounded-full bg-black/45">
            <Icon name="people" size={15} color="#fff" />
          </View>
        ) : null}
      </View>
      <Text className="mt-2 text-[15px] text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{album.title}</Text>
      <Text className="mt-0.5 text-xs text-muted-foreground" numberOfLines={1}>
        {span ? `${count} · ${span}` : count}
      </Text>
    </Pressable>
  );
});
