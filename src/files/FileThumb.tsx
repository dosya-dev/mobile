import { useEffect, useMemo, useState } from "react";
import { PixelRatio, StyleSheet, View, useWindowDimensions } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Icon, type IconName } from "@/ui/Icon";
import { useColorTheme } from "@/theme/useColorTheme";
import { fileKind } from "./format";
import { imageCachePolicy } from "./cachePolicy";
import { thumbCandidates, thumbPlaceholder } from "./thumbSource";
import { mayPersistBytes } from "./cachePolicy";
import { VideoPoster } from "./VideoPoster";
import type { FileItem } from "./types";

const ICON: Record<ReturnType<typeof fileKind>, IconName> = {
  image: "image",
  video: "videocam",
  audio: "musical-notes",
  pdf: "document-text", office: "document-attach",
  text: "document",
  book: "book-outline",
  other: "document-outline",
};

const BOX_BASE = { overflow: "hidden", alignItems: "center", justifyContent: "center" } as const;
/** The image tile's box per variant; the same shapes the class names below give the other kinds. */
const BOX = StyleSheet.create({
  photo: { ...BOX_BASE, aspectRatio: 1, width: "100%" },
  grid: { ...BOX_BASE, aspectRatio: 1, width: "100%", borderRadius: 8 },
  list: { ...BOX_BASE, height: 40, width: 40, borderRadius: 6 },
});

/**
 * A file's visual: the real image thumbnail for image/HEIC files (cached on disk,
 * loaded with the mobile Bearer token), a poster frame for videos (VideoPoster),
 * and the file-type icon for everything else (or when a thumbnail fails to load).
 *
 * `variant="list"` renders a small 40pt square; `variant="grid"` fills a square tile.
 */
export function FileThumb({ file, variant, live, columns = 3, aspectRatio, onImageSize }: {
  file: FileItem; variant: "list" | "grid" | "photo"; live?: boolean;
  /** Tiles across the window, to pick the derivative (3 by default; the Board is 2-up). */
  columns?: number;
  /** Draws the box at this shape instead of square (the Board's own-shape tiles). */
  aspectRatio?: number;
  /** Reports the picture's pixel size once it has loaded. */
  onImageSize?: (width: number, height: number) => void;
}) {
  const { tokens } = useColorTheme();
  const kind = fileKind(file.mime_type, file.extension);
  const isGrid = variant !== "list";

  // Ordered fallbacks, cheapest first - see thumbSource.ts. `attempt` walks
  // them; running off the end shows the file-type icon.
  // A photo tile is a grid tile without the rounding: the library packs tiles
  // edge to edge with 2pt gutters, the platform photo convention.
  // Grid tiles are a third of the window wide (both grids are 3-up); in
  // physical pixels that picks the derivative (see gridThumbSize).
  const { width: windowWidth } = useWindowDimensions();
  const tilePx = isGrid ? PixelRatio.getPixelSizeForLayoutSize(windowWidth / columns) : undefined;
  const candidates = useMemo(
    () => (kind === "image" ? thumbCandidates(file, variant === "list" ? "list" : "grid", tilePx) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, variant, tilePx, file.id, file.current_version, file.mime_type, file.extension],
  );
  // The camera's preview, shown at once in a grid tile while the 512 decodes
  // server-side (see thumbPlaceholder). Only for files whose bytes may be
  // cached: a view-only or locked file keeps its single, memory-only request.
  const placeholder = useMemo(
    () => (kind === "image" && variant !== "list" && mayPersistBytes(file) ? thumbPlaceholder(file, "grid", tilePx) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, variant, tilePx, file.id, file.current_version, file.mime_type, file.extension, file.lock_mode],
  );
  const [attempt, setAttempt] = useState(0);
  // A recycled row points the same component at a different file; without this
  // it would inherit the previous file's exhausted attempt count and render an
  // icon for a picture that loads perfectly well.
  useEffect(() => { setAttempt(0); }, [file.id, file.current_version]);

  const source = candidates[attempt];
  const box =
    (variant === "photo" ? "aspect-square w-full" : isGrid ? "aspect-square w-full rounded-lg" : "h-10 w-10 rounded-md") +
    " overflow-hidden bg-muted items-center justify-center";

  if (source) {
    return (
      // Plain styles, not class names, and nothing but the picture inside:
      // this is the tile a photo grid builds a couple of hundred times while
      // it scrolls, and scrolling there is limited by the JS thread (measured
      // on a Galaxy A06, 11-27). The box's own tint is what shows until the
      // picture arrives; there used to be a pulsing layer over it, plus a
      // state change and a second render per tile to take it away again.
      <View testID="file-thumb" style={[variant === "photo" ? BOX.photo : isGrid ? BOX.grid : BOX.list, aspectRatio ? { aspectRatio } : null, { backgroundColor: tokens.muted }]}>
        <ExpoImage
          testID={`thumb-img-${file.id}`}
          // Smart Invert must leave photos (and coloured icons) as they are.
          accessibilityIgnoresInvertColors
          source={{ uri: source.uri, headers: source.headers }}
          style={{ width: "100%", height: "100%" }}
          contentFit="cover"
          // Only on the first candidate: a fallback to the original must not
          // keep re-requesting a preview the server already said is missing.
          placeholder={attempt === 0 && placeholder ? { uri: placeholder.uri, headers: placeholder.headers } : undefined}
          placeholderContentFit="cover"
          transition={120}
          // A view-only or locked file renders but is never written to disk.
          cachePolicy={imageCachePolicy(file)}
          recyclingKey={source.uri}
          onLoad={onImageSize ? (e) => { if (e?.source?.width && e.source.height) onImageSize(e.source.width, e.source.height); } : undefined}
          onError={(e) => {
            const reason = e?.error ?? "unknown";
            // A cancelled request is not a broken URL. Scrolling past a row
            // tears its load down mid-flight, and Glide reports that the same
            // way it reports a real failure - so counting it against the
            // candidate list burns through the fallbacks and strands a
            // perfectly good picture on a file icon. Leave the attempt where
            // it is; the view re-requests when it comes back on screen.
            if (/cancel/i.test(reason)) return;
            if (__DEV__) {
              console.warn(`[FileThumb] ${file.id} attempt ${attempt} failed: ${source.uri} - ${reason}`);
            }
            setAttempt((n) => n + 1);
          }}
        />
        {live ? (
          <View testID="live-glyph" className="absolute bottom-1 start-1 h-4 w-4 items-center justify-center rounded-full bg-black/50">
            <View className="h-2.5 w-2.5 rounded-full border border-white" />
          </View>
        ) : null}
      </View>
    );
  }

  if (kind === "video") {
    // A still frame of the video (see posterCache.ts), over the glyph it
    // replaces once it loads. Grid tiles keep a small play mark on top so a
    // poster still reads as a video rather than a photo.
    const glyph = isGrid
      ? <Icon name="play-circle" size={44} color={tokens.mutedForeground} />
      : <Icon name={ICON.video} size={22} color={tokens.mutedForeground} />;
    return (
      <View testID="file-thumb" className={box}>
        {/* Keyed: its stage belongs to one video, and a recycling list re-points this tile at another. */}
        <VideoPoster key={file.id} file={file} fallback={glyph} />
        {isGrid ? (
          <View testID="video-glyph" className="absolute bottom-1 start-1 rounded-full bg-black/50 p-0.5">
            <Icon name="play" size={12} color="#ffffff" />
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View testID="file-thumb" className={box}>
      <Icon name={ICON[kind]} size={isGrid ? 40 : 22} color={tokens.mutedForeground} />
    </View>
  );
}
