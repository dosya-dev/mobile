import { View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Icon } from "@/ui/Icon";
import { useColorTheme } from "@/theme/useColorTheme";
import { getAccessToken } from "@/auth/authStore";
import { fileThumbUrl } from "@/files/fileUrl";

/**
 * A cover's thumbnail as an image source. `noraw=1` asks /thumb for a real
 * thumbnail only: without it the server redirects to /raw for formats it does
 * not resize, and a cover must never pull original bytes.
 */
export function musicCoverSource(fileId: string) {
  const token = getAccessToken();
  return { uri: `${fileThumbUrl(fileId, 256)}&noraw=1`, headers: token ? { Authorization: `Bearer ${token}` } : undefined };
}

/** One cover (a tag album, an artist) or a list's up-to-four song covers as a 2x2 mosaic; a note glyph when there are none. */
export function ListCover({ fileIds, size, radius = 10, round = false }: { fileIds: string[]; size: number; radius?: number; round?: boolean }) {
  const { tokens } = useColorTheme();
  const ids = fileIds.slice(0, 4);
  const box = { width: size, height: size, borderRadius: round ? size / 2 : radius, overflow: "hidden" as const };
  if (ids.length === 0) {
    return (
      <View testID="music-cover-empty" className="items-center justify-center bg-muted" style={box}>
        <Icon name="musical-notes" size={Math.round(size * 0.4)} color={tokens.mutedForeground} />
      </View>
    );
  }
  const tile = ids.length >= 4 ? size / 2 : size;
  const shown = ids.length >= 4 ? ids : ids.slice(0, 1);
  return (
    <View testID="music-cover" className="flex-row flex-wrap bg-muted" style={box}>
      {shown.map((id) => (
        <ExpoImage key={id} source={musicCoverSource(id)} style={{ width: tile, height: tile }} contentFit="cover" cachePolicy="disk" recyclingKey={id} />
      ))}
    </View>
  );
}
