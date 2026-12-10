// An album drawn as a Trip: the route map numbering each place in the order
// the album's photos reached it, then one section per place under the same
// number, then "No location" last (no number, no map stop) holding every
// photo without a location, so nothing is dropped. With no geotagged photo
// there is no map and every photo sits under "No location". Mirrors the web
// TripBody (apps/web/src/components/album/layouts/trip-body.tsx).
import { useCallback, useEffect, useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import { fileKind } from "@/files/format";
import { fileOpenPath } from "@/files/file-open";
import { useViewerList } from "@/viewer/viewerStore";
import { PhotoTile, VideoTile, libraryCellKey, libraryCells, type LibraryCell, type TileProps } from "@/library/LibraryBrowser";
import type { LibraryItem } from "@/library/api";
import { PLACES_MAX_ITEMS, UNNAMED_PLACE_KEY, type AlbumPlaceSection } from "@/album/api";
import { useAlbumPlaces } from "@/album/hooks";
import { LAYOUT_LABEL_KEY } from "@/album/layout";
import { placeLabel, tripRange } from "@/album/places";
import { albumSpan } from "@/album/components/AlbumCard";
import { formatNumber } from "@/lib/format-locale";
import { ErrorState } from "@/ui/EmptyState";
import { TripRouteMap, type RouteStop } from "@/album/components/TripRouteMap";
import type { AlbumBodyProps } from "./types";
import { useStickyHeaders } from "@/lib/useStickyHeaders";

const COLUMNS = 3;
const GUTTER = 2;
const TILE_CELL = { flexDirection: "row", padding: GUTTER / 2 } as const;
/** The section key of the no-location photos; places are keyed by their index. */
export const NO_LOCATION_KEY = "no-location";
const EMPTY: LibraryItem[] = [];

interface SectionMeta {
  /** The number on the map, when every place is on it. */
  n?: string;
  name: string;
  sub?: string;
}

const hasPoint = (s: AlbumPlaceSection): s is AlbumPlaceSection & { latitude: number; longitude: number } =>
  Number.isFinite(s.latitude) && Number.isFinite(s.longitude);

export function TripBody({ wsId, albumId, album, selecting, selected, onToggle, onLoadedFiles, empty }: AlbumBodyProps) {
  const t = useT();
  const router = useRouter();
  const setViewerList = useViewerList((s) => s.setViewerList);
  const q = useAlbumPlaces(wsId, albumId);
  const sections = q.data?.sections;
  const noLocation = q.data?.noLocation ?? EMPTY;

  const stops = useMemo<RouteStop[]>(
    () => (sections ?? []).filter(hasPoint).map((s) => ({ name: placeLabel(s, t), latitude: s.latitude, longitude: s.longitude })),
    [sections, t],
  );
  // Numbers only make sense next to the map: every place must be on it.
  const numbered = stops.length > 0 && stops.length === (sections?.length ?? 0);

  // What the viewer pages through and remove walks: the places in route order, then no-location.
  const files = useMemo(() => [...(sections ?? []).flatMap((s) => s.items), ...noLocation], [sections, noLocation]);
  useEffect(() => { if (q.data) onLoadedFiles(files); }, [q.data, files, onLoadedFiles]);

  const { cells, headers, meta } = useMemo(() => {
    const m = new Map<string, SectionMeta>();
    const groups = (sections ?? []).map((s, i) => {
      const key = `place-${i}`;
      m.set(key, { n: numbered ? String(i + 1) : undefined, name: placeLabel(s, t), sub: tripRange(s.from_day, s.to_day, false) });
      return { key, label: "", count: s.items.length, files: s.items };
    });
    if (noLocation.length > 0) {
      m.set(NO_LOCATION_KEY, { name: t("album.label.noLocation") });
      groups.push({ key: NO_LOCATION_KEY, label: "", count: noLocation.length, files: noLocation });
    }
    return { ...libraryCells(groups, COLUMNS), meta: m };
  }, [sections, noLocation, numbered, t]);
  const sticky = useStickyHeaders(headers);

  const summary = useMemo(() => {
    const count = t("album.label.countItems", { count: files.length });
    // The whole album's span, located or not, drawn like the Albums cards; the unnamed place is a section but not a named place.
    // A reduce, not Math.min(...spread): up to 20k files, past the engine's argument limits on Hermes.
    const bounds = files.reduce<[number, number] | null>((b, f) => {
      const at = f.taken_at;
      if (!Number.isFinite(at)) return b;
      return b ? [Math.min(b[0], at), Math.max(b[1], at)] : [at, at];
    }, null);
    const span = bounds ? albumSpan(bounds[0], bounds[1]) : "";
    const named = (sections ?? []).filter((s) => s.key !== UNNAMED_PLACE_KEY).length;
    return [...(span ? [span] : []), count, ...(named > 0 ? [t("album.label.countPlaces", { count: named })] : [])].join(" · ");
  }, [sections, files, t]);

  const open = useCallback((f: LibraryItem) => {
    setViewerList(files, album.title);
    router.push(fileOpenPath(f) as never);
  }, [files, album.title, router, setViewerList]);

  if (q.isLoading) {
    return <View className="flex-1 items-center justify-center"><ActivityIndicator testID="trip-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  }
  if (q.isError || !q.data) {
    return (
      <ErrorState testID="trip-error" icon="images-outline" cards="photos" body={t("album.memories.errorBody")} onRetry={() => void q.refetch()} />
    );
  }
  if (files.length === 0) return empty;

  const tile = (f: LibraryItem, row: number, col: number): TileProps => ({
    file: f, selectable: selecting, selected: selected.has(f.id), checks: selecting, row, col, onOpen: () => open(f), onToggle: () => onToggle(f.id),
  });

  return (
    <FlashList
      testID="trip-body"
      data={cells}
      keyExtractor={libraryCellKey}
      numColumns={COLUMNS}
      extraData={selected}
      getItemType={(cell: LibraryCell) => (cell.t === "file" ? (isVideo(cell.file) ? "video" : "photo") : cell.t)}
      overrideItemLayout={(l, cell) => { if (cell.t === "header") l.span = COLUMNS; }}
      stickyHeaderIndices={sticky.stickyHeaderIndices}
      onLoad={sticky.onLoad}
      contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: GUTTER / 2 }}
      ListHeaderComponent={
        <View className="gap-3 pb-1 pt-1">
          <View className="flex-row flex-wrap items-center gap-2 px-3">
            <View testID="trip-badge" className="h-[22px] justify-center rounded-full border border-border px-2">
              <Text className="text-[11.5px] text-foreground" style={{ fontFamily: fonts.bold }}>{t(LAYOUT_LABEL_KEY.trip)}</Text>
            </View>
            <Text testID="trip-summary" className="text-[13px] text-muted-foreground">{summary}</Text>
          </View>
          {numbered ? <TripRouteMap stops={stops} /> : null}
        </View>
      }
      ListFooterComponent={
        q.data.truncated ? (
          <Text testID="trip-truncated" className="px-4 pt-4 text-center text-xs text-muted-foreground">
            {t("album.label.showingYourNewestPhotosWithAPlace", { count: formatNumber(PLACES_MAX_ITEMS) })}
          </Text>
        ) : null
      }
      renderItem={({ item: cell }) => {
        if (cell.t === "pad") return null;
        if (cell.t === "header") {
          const s = meta.get(cell.key);
          return (
            <View testID={`trip-section-${cell.key}`} accessibilityRole="header" className="flex-row items-center gap-2 bg-background px-3 pb-2 pt-5">
              {s?.n ? (
                <View testID="trip-stop-number" className="h-[22px] w-[22px] items-center justify-center rounded-full bg-foreground">
                  <Text className="text-[11.5px] text-background" style={{ fontFamily: fonts.bold }}>{s.n}</Text>
                </View>
              ) : null}
              <Text className="shrink text-[17px] text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{s?.name ?? ""}</Text>
              {s?.sub ? <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>{s.sub}</Text> : null}
            </View>
          );
        }
        const p = tile(cell.file, cell.row, cell.col);
        return <View style={TILE_CELL}>{isVideo(cell.file) ? <VideoTile key={p.file.id} {...p} square /> : <PhotoTile {...p} />}</View>;
      }}
    />
  );
}

const isVideo = (f: LibraryItem) => fileKind(f.mime_type, f.extension) === "video";
