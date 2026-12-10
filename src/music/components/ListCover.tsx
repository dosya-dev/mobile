import { useState } from "react";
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

/**
 * Whether a song's tags say it has artwork: false only when the tags were read
 * (`done`/`none`) and held no picture. A failed read (`error`, which also
 * stores has_artwork 0) or no tag row yet stays undefined, so the cover is
 * still tried.
 */
export function artworkHint(meta: { has_artwork?: 0 | 1 | null; status?: string | null } | null | undefined): boolean | undefined {
  if (!meta) return undefined;
  if (meta.has_artwork === 1) return true;
  if (meta.has_artwork === 0 && (meta.status === "done" || meta.status === "none")) return false;
  return undefined;
}

/** The note glyph: no covers, a song known to have no artwork, or a thumbnail the server refused. */
function Note({ size, box, testID }: { size: number; box: object; testID: string }) {
  const { tokens } = useColorTheme();
  return (
    <View testID={testID} className="items-center justify-center bg-muted" style={box}>
      <Icon name="musical-notes" size={Math.round(size * 0.4)} color={tokens.mutedForeground} />
    </View>
  );
}

/**
 * One cover (a tag album, an artist) or a list's up-to-four song covers as a
 * 2x2 mosaic; a note glyph when there are none. Audio without embedded art
 * gets a 415 from /thumb (`noraw=1`), so a failed load shows the note rather
 * than an empty tile, and `hasArtwork={false}` (the song's tags say there is
 * no art) skips the request altogether. Undefined means "try".
 */
export function ListCover({ fileIds, size, radius = 10, round = false, hasArtwork }: { fileIds: string[]; size: number; radius?: number; round?: boolean; hasArtwork?: boolean }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const ids = fileIds.slice(0, 4);
  const box = { width: size, height: size, borderRadius: round ? size / 2 : radius, overflow: "hidden" as const };
  if (ids.length === 0 || hasArtwork === false) return <Note size={size} box={box} testID="music-cover-empty" />;
  const tile = ids.length >= 4 ? size / 2 : size;
  const shown = ids.length >= 4 ? ids : ids.slice(0, 1);
  if (shown.length === 1 && failed.has(shown[0])) return <Note size={size} box={box} testID="music-cover-fallback" />;
  return (
    <View testID="music-cover" className="flex-row flex-wrap bg-muted" style={box}>
      {shown.map((id) =>
        failed.has(id) ? (
          <Note key={id} size={tile} box={{ width: tile, height: tile }} testID="music-cover-fallback" />
        ) : (
          <ExpoImage
            key={id}
            testID="music-cover-image"
            source={musicCoverSource(id)}
            style={{ width: tile, height: tile }}
            contentFit="cover"
            cachePolicy="disk"
            recyclingKey={id}
            onError={() => setFailed((prev) => new Set(prev).add(id))}
          />
        ),
      )}
    </View>
  );
}
