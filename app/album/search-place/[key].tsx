// /album/search-place/[key]: every visible photo and video of a place from
// Album search's Places row (a town or a whole country), newest first,
// grouped by month in the Library's tiles, open-only. Archived photos are
// included and carry the Archived badge. Pages follow next_cursor (never the
// page length); an id already shown is dropped. Mirrors the web's
// pages/album/search-place.tsx.
import { useMemo } from "react";
import { ActivityIndicator, RefreshControl, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FlashList } from "@shopify/flash-list";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useLocale, useT } from "@/lib/i18n";
import { usePullRefresh } from "@/lib/usePullRefresh";
import { fileOpenPath } from "@/files/file-open";
import { libraryCellKey, libraryCells, type LibraryCell } from "@/library/LibraryBrowser";
import { useViewerList } from "@/viewer/viewerStore";
import { isAlbumSearchOff, mergeSearchItems, searchAlbumPlace, type SearchItem } from "@/album/api";
import { countryName, placeLabel } from "@/album/places";
import { useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { SEARCH_COLUMNS, SearchTile, monthGroupsOf, searchCellType } from "@/album/components/SearchGrid";

/** Under ["albums", ws]: an archive or unarchive in the viewer refreshes the badges. */
export const searchPlaceKey = (ws: string | null, key: string) => ["albums", ws, "search-place", key] as const;

export default function SearchPlaceScreen() {
  const t = useT();
  const router = useRouter();
  const { locale } = useLocale();
  const { tokens } = useColorTheme();
  const { key } = useLocalSearchParams<{ key: string }>();
  const placeKey = typeof key === "string" ? key : "";
  const { wsId } = useAlbumWorkspace();
  const setViewerList = useViewerList((s) => s.setViewerList);

  const q = useInfiniteQuery({
    queryKey: searchPlaceKey(wsId, placeKey),
    queryFn: ({ pageParam }) => searchAlbumPlace(wsId as string, placeKey, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!wsId && !!placeKey,
  });
  const pull = usePullRefresh(() => q.refetch());

  const pages = q.data?.pages;
  const place = pages?.[0]?.place ?? null;
  const items = useMemo(() => (pages ?? []).reduce<SearchItem[]>((acc, p) => mergeSearchItems(acc, p.items), []), [pages]);
  const { cells, headers } = useMemo(() => libraryCells(monthGroupsOf(items), SEARCH_COLUMNS), [items]);

  const isCountry = placeKey.startsWith("cc:");
  const title = place ? placeLabel({ key: isCountry ? place.country_code : place.key, name: place.name, country: place.country }, t, locale) : t("album.label.places");
  const country = place && !isCountry && place.country && place.country !== place.name ? countryName(place.country_code, place.country, locale) : null;

  const open = (f: SearchItem) => {
    setViewerList(items, title, "byItem");
    router.push(fileOpenPath(f) as never);
  };

  let body;
  if (!wsId || q.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="search-place-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (isAlbumSearchOff(q.error)) {
    // Album or its search switched off (or a deep link into a workspace without it): not a retry.
    body = <AlbumEmpty testID="album-off" icon="images-outline" title={t("album.empty.albumIsNotAvailableInThisWorkspace")} />;
  } else if (q.error && items.length === 0) {
    body = (
      <AlbumEmpty testID="search-place-error" icon="alert-circle-outline" title={t("album.search.error")}>
        <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void q.refetch()} />
      </AlbumEmpty>
    );
  } else if (items.length === 0) {
    body = <AlbumEmpty testID="search-place-empty" icon="location-outline" title={t("album.search.noResults", { query: title })} />;
  } else {
    body = (
      <FlashList
        testID="search-place-list"
        data={cells}
        keyExtractor={libraryCellKey}
        numColumns={SEARCH_COLUMNS}
        getItemType={searchCellType}
        overrideItemLayout={(l, cell) => { if (cell.t === "header") l.span = SEARCH_COLUMNS; }}
        stickyHeaderIndices={headers}
        contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: 1 }}
        onEndReached={q.hasNextPage && !q.isFetchingNextPage ? () => void q.fetchNextPage() : undefined}
        onEndReachedThreshold={0.6}
        ListHeaderComponent={country ? (
          <Text testID="search-place-country" className="px-3 pb-1 pt-3 text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{country}</Text>
        ) : null}
        ListFooterComponent={q.isFetchingNextPage ? <View className="py-6"><ActivityIndicator testID="search-place-more" /></View> : null}
        renderItem={({ item: cell }: { item: LibraryCell }) => {
          if (cell.t === "pad") return null;
          if (cell.t === "header") {
            return (
              <View accessibilityRole="header" className="flex-row items-baseline gap-2 bg-background px-3 pb-1.5 pt-4">
                <Text className="shrink text-sm text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{cell.title}</Text>
                <Text className="text-xs text-muted-foreground">{t("album.label.countItems", { count: cell.count })}</Text>
              </View>
            );
          }
          const f = cell.file as SearchItem;
          return <SearchTile file={f} row={cell.row} col={cell.col} onOpen={() => open(f)} />;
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
