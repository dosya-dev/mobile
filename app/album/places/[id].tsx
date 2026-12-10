// /album/places/[id]: one trip from Album's Places tab. Its photos and videos
// grouped by place ("Kaş · 12–15 Jul"), each place a run of the Library's
// tiles. A tap opens the viewer paging through the whole trip. When every place
// has a point, the route map sits on top and each place carries its number on
// it, as on web (apps/web/src/pages/album/place-trip.tsx).
import { useMemo } from "react";
import { ActivityIndicator, RefreshControl, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FlashList } from "@shopify/flash-list";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ApiError } from "@/api/errors";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { usePullRefresh } from "@/lib/usePullRefresh";
import { fileKind } from "@/files/format";
import { fileOpenPath } from "@/files/file-open";
import { useViewerList } from "@/viewer/viewerStore";
import { PhotoTile, VideoTile, libraryCellKey, type LibraryCell, type TileProps } from "@/library/LibraryBrowser";
import type { LibraryItem } from "@/library/api";
import { usePlaceTrip } from "@/album/hooks";
import { isAlbumNotEnabled, type PlaceSection } from "@/album/api";
import { useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { placeLabel, tripCells, tripRange, tripTitle } from "@/album/places";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { useStickyHeaders } from "@/lib/useStickyHeaders";
import { TripRouteMap, type RouteStop } from "@/album/components/TripRouteMap";

const COLUMNS = 3;
const GUTTER = 2;
const TILE_CELL = { flexDirection: "row", padding: GUTTER / 2 } as const;
const noop = () => {};

const hasPoint = (s: PlaceSection): s is PlaceSection & { latitude: number; longitude: number } =>
  Number.isFinite(s.latitude) && Number.isFinite(s.longitude);

export default function PlaceTripScreen() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const tripId = id ?? "";
  const { wsId } = useAlbumWorkspace();
  const q = usePlaceTrip(wsId, tripId);
  const pull = usePullRefresh(() => q.refetch());
  const setViewerList = useViewerList((s) => s.setViewerList);

  const detail = q.data;
  const title = detail ? tripTitle(detail.trip, t) : t("album.label.places");
  const { cells, headers } = useMemo(() => tripCells(detail?.sections ?? [], COLUMNS, t), [detail, t]);
  const sticky = useStickyHeaders(headers);
  // The viewer pages through the trip in the order it is shown.
  const files = useMemo<LibraryItem[]>(() => (detail?.sections ?? []).flatMap((s) => s.items), [detail]);
  // The sections as map stops, in the order the trip reached them; an older server sends no points.
  const stops = useMemo<RouteStop[]>(
    () => (detail?.sections ?? []).filter(hasPoint).map((s) => ({ name: placeLabel(s, t), latitude: s.latitude, longitude: s.longitude })),
    [detail, t],
  );
  // Numbers only make sense next to the map: every place must be on it.
  const numbered = stops.length > 0 && stops.length === (detail?.sections.length ?? 0);
  const numbers = useMemo(
    () => new Map(numbered ? (detail?.sections ?? []).map((s, i) => [s.key, String(i + 1)] as const) : []),
    [detail, numbered],
  );

  const open = (f: LibraryItem) => {
    setViewerList(files, title);
    router.push(fileOpenPath(f) as never);
  };

  let body;
  if (!wsId || q.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="trip-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (q.isError || !detail) {
    // A trip's id is its first and last photo's time, so it changes when photos are added or removed at either end.
    // A 404 that says Album is off here is not a changed trip.
    const off = isAlbumNotEnabled(q.error);
    const gone = !off && q.error instanceof ApiError && q.error.status === 404;
    body = off ? (
      <AlbumEmpty testID="album-off" icon="images-outline" title={t("album.empty.albumIsNotAvailableInThisWorkspace")} />
    ) : gone ? (
      <AlbumEmpty testID="trip-gone" icon="location-outline" title={t("album.empty.thisTripHasChanged")} />
    ) : (
      <ErrorState testID="trip-error" icon="images-outline" cards="photos" body={t("album.memories.errorBody")} onRetry={() => void q.refetch()} />
    );
  } else {
    const tile = (f: LibraryItem, row: number, col: number): TileProps => ({
      file: f, selectable: false, selected: false, checks: false, row, col, onOpen: () => open(f), onToggle: noop,
    });
    body = (
      <FlashList
        testID="trip-list"
        data={cells}
        keyExtractor={libraryCellKey}
        numColumns={COLUMNS}
        getItemType={(cell: LibraryCell) => (cell.t === "file" ? (isVideo(cell.file) ? "video" : "photo") : cell.t)}
        overrideItemLayout={(l, cell) => { if (cell.t === "header") l.span = COLUMNS; }}
        stickyHeaderIndices={sticky.stickyHeaderIndices}
        onLoad={sticky.onLoad}
        contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: GUTTER / 2 }}
        ListHeaderComponent={
          <View className="gap-3 pb-1 pt-3">
            <Text className="px-3 text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>
              {`${tripRange(detail.trip.from_day, detail.trip.to_day, true)} · ${t("album.label.countItems", { count: detail.trip.count })}`}
            </Text>
            {numbered ? <TripRouteMap stops={stops} /> : null}
          </View>
        }
        renderItem={({ item: cell }) => {
          if (cell.t === "pad") return null;
          if (cell.t === "header") {
            const n = numbers.get(cell.key);
            return (
              <View testID={`trip-section-${cell.key}`} accessibilityRole="header" className="flex-row items-center gap-2 bg-background px-3 pb-1.5 pt-4">
                {n ? (
                  <View testID="trip-stop-number" className="h-[20px] w-[20px] items-center justify-center rounded-full bg-foreground">
                    <Text className="text-[11px] text-background" style={{ fontFamily: fonts.bold }}>{n}</Text>
                  </View>
                ) : null}
                <Text className="shrink text-sm text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{cell.title}</Text>
                <Text className="text-xs text-muted-foreground">{t("album.label.countItems", { count: cell.count })}</Text>
              </View>
            );
          }
          const p = tile(cell.file, cell.row, cell.col);
          return <View style={TILE_CELL}>{isVideo(cell.file) ? <VideoTile key={p.file.id} {...p} square /> : <PhotoTile {...p} />}</View>;
        }}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title }} />
      {body}
    </SafeAreaView>
  );
}

const isVideo = (f: LibraryItem) => fileKind(f.mime_type, f.extension) === "video";
