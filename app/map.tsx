import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, SectionList, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useRouter } from "expo-router";
import { Icon } from "@/ui/Icon";
import { useQuery } from "@tanstack/react-query";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useWorkspaces } from "@/files/hooks";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { getMapPins, hasBasemap, type MapPin } from "@/map/api";
import { NativeMap } from "@/map/NativeMap";
import { useLocale, useT } from "@/lib/i18n";
import { byteCount, formatDateWith } from "@/lib/format-locale";
import { IconButton } from "@/ui/IconButton";
import { getLocales } from "expo-localization";
import { mapListSections, mapPlaceSections, type MapListSection } from "@/map/listSections";
import { geocoderAvailable, placeKey, resolvePlaces } from "@/map/places";

/**
 * Where the photos were taken.
 *
 * This screen owns the data and the navigation; the map component owns only
 * the drawing (NativeMap.tsx, a native view on both phones). Pins are fetched here because /api/map/pins is authenticated.
 *
 * `slim` asks the API for just the four fields a pin needs: the full rows
 * (name, mime, uploader, share and comment counts) are 927KB at 2000 pins.
 */
export default function MapScreen() {
  const t = useT();
  const router = useRouter();
  const { scheme, tokens } = useColorTheme();
  const workspaces = useWorkspaces();
  const ws = useWorkspaceStore((s) => s.activeId) ?? workspaces.data?.[0]?.id ?? null;
  const dark = scheme === "dark";

  const pinsQ = useQuery({
    queryKey: ["map-pins", ws],
    enabled: !!ws,
    queryFn: () => getMapPins(ws as string),
    // Locations only change when something is uploaded or the scanner catches
    // up. Refetching a library-sized pin list every time this screen regains
    // focus costs a lot and moves nothing on the map.
    staleTime: 5 * 60_000,
  });

  const basemapQ = useQuery({
    queryKey: ["map-basemap"],
    queryFn: hasBasemap,
    staleTime: 5 * 60_000,
  });

  const pins: MapPin[] = useMemo(() => pinsQ.data?.pins ?? [], [pinsQ.data]);

  // The map's non-visual alternative (and a plain index for anyone): the same
  // located items as a list. It needs names and dates, which the slim pins
  // used for the dots leave out, so it fetches the full rows, and only once
  // someone opens it.
  const [asList, setAsList] = useState(false);
  const listQ = useQuery({
    queryKey: ["map-pins-full", ws],
    enabled: !!ws && asList,
    queryFn: () => getMapPins(ws as string, undefined, { full: true }),
    staleTime: 5 * 60_000,
  });
  // Place names for the list, from the phone's geocoder (src/map/places.ts).
  // Resolved only once the list is open and its rows are in; until then, and
  // whenever a lookup fails (offline, throttled, an older build without the
  // geocoder), the list stays grouped by day.
  const { locale } = useLocale();
  const listPins = listQ.data?.pins;
  const placeKeys = useMemo(
    () => [...new Set((listPins ?? []).filter((p) => p.kind === "file").map((p) => placeKey(p.latitude, p.longitude)))],
    [listPins],
  );
  const placesQ = useQuery({
    queryKey: ["map-places", locale, placeKeys],
    enabled: asList && !!listPins && placeKeys.length > 0 && geocoderAvailable(),
    queryFn: () => resolvePlaces(placeKeys, locale),
    staleTime: Infinity,
    retry: false,
  });
  const sections = useMemo(() => {
    const all = listPins ?? [];
    if (placesQ.data) return mapPlaceSections(all, placesQ.data, getLocales()[0]?.regionCode ?? null);
    return mapListSections(all);
  }, [listPins, placesQ.data]);

  // A folder pin is a folder: sending its id to /file would open a viewer for
  // something that has no bytes.
  const onOpen = useCallback(
    (id: string, kind: "file" | "folder") => router.push(kind === "folder" ? `/folder/${id}` : `/file/${id}`),
    [router],
  );

  const failed = pinsQ.isError || !ws;
  const empty = !pinsQ.isLoading && !failed && pins.length === 0;

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t("map.heading.map"),
          headerRight: () =>
            failed || empty ? null : (
              <IconButton
                testID="map-list-toggle"
                icon={asList ? "map-outline" : "list-outline"}
                color={tokens.foreground}
                accessibilityLabel={asList ? t("map.action.showMap") : t("map.action.showList")}
                onPress={() => setAsList((v) => !v)}
              />
            ),
        }}
      />

      {failed ? (
        <View className="mt-16 items-center px-8" testID="map-error">
          <Icon name="cloud-offline-outline" size={26} color={tokens.mutedForeground} />
          <Text className="mt-2 text-center text-sm text-muted-foreground">
            {t("map.error.couldnTLoadYourMap")}
          </Text>
          <Pressable
            testID="map-retry"
            accessibilityRole="button"
            onPress={() => void pinsQ.refetch()}
            className="mt-3 rounded-lg border border-border px-3 py-1.5"
          >
            <Text className="text-xs text-foreground">{t("common.retry")}</Text>
          </Pressable>
        </View>
      ) : asList ? (
        <MapList
          loading={listQ.isLoading}
          failed={listQ.isError}
          onRetry={() => void listQ.refetch()}
          sections={sections}
          onOpen={onOpen}
        />
      ) : (
        <View className="flex-1">
          {/* Mounted once the basemap probe has settled: the style is chosen
              once, and a map told "no tiles" too early stayed tile-less. */}
          {basemapQ.isFetched ? (
            <View
              className="flex-1"
              // Pins drawn on a native map are not reachable by a screen reader:
              // the map is one element that says what it shows, and the header's
              // list button is the way in.
              accessible
              accessibilityRole="image"
              accessibilityLabel={t("map.accessibility.mapOfCountPhotoLocations", { count: pins.length })}
            >
              <NativeMap pins={pins} dark={dark} hasBasemap={basemapQ.data === true} fitKey={ws} onOpen={onOpen} />
            </View>
          ) : null}

          {pinsQ.isLoading ? (
            <View className="absolute inset-0 items-center justify-center" testID="map-loading">
              <ActivityIndicator color={tokens.primary} />
            </View>
          ) : null}

          {empty ? (
            <View className="absolute inset-0 items-center justify-center px-10" testID="map-empty">
              <Icon name="location-outline" size={30} color={tokens.mutedForeground} />
              <Text className="mt-2 text-center text-sm text-foreground" style={{ fontFamily: fonts.medium }}>
                {t("map.empty.noGeotaggedPhotosYet")}
              </Text>
              <Text className="mt-1 text-center text-xs text-muted-foreground">
                {t("map.description.photosTakenOnAPhoneUsuallyCarryGPSCoordinatesBackThemUpAndThey")}
              </Text>
            </View>
          ) : null}

          {!empty && pins.length > 0 ? (
            <View className="absolute start-4 top-4 rounded-full bg-card px-2.5 py-1" testID="map-count">
              <Text className="text-xs text-foreground">
                {t("map.label.gpsLocated", { gps: byteCount(pins.length) })}
              </Text>
            </View>
          ) : null}
        </View>
      )}
    </SafeAreaView>
  );
}

/** The located items grouped by place (or by day), each row opening its file (or folder). */
function MapList(props: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  sections: MapListSection[];
  onOpen: (id: string, kind: "file" | "folder") => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  if (props.loading) {
    return (
      <View className="flex-1 items-center justify-center" testID="map-list-loading">
        <ActivityIndicator color={tokens.primary} />
      </View>
    );
  }
  if (props.failed) {
    return (
      <View className="mt-16 items-center px-8" testID="map-list-error">
        <Text className="text-center text-sm text-muted-foreground">{t("map.error.couldnTLoadYourMap")}</Text>
        <Pressable
          testID="map-list-retry"
          accessibilityRole="button"
          onPress={props.onRetry}
          className="mt-3 rounded-lg border border-border px-3 py-1.5"
        >
          <Text className="text-xs text-foreground">{t("common.retry")}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <SectionList
      testID="map-list"
      sections={props.sections}
      keyExtractor={(pin) => `${pin.kind}:${pin.id}`}
      stickySectionHeadersEnabled={false}
      renderSectionHeader={({ section }) => (
        <Text
          accessibilityRole="header"
          className="px-5 pb-1 pt-4 text-xs text-muted-foreground"
          style={{ fontFamily: fonts.medium }}
        >
          {section.key === "folders"
            ? t("common.label.folders")
            : section.place === "unknown"
              ? t("map.label.otherPlaces")
              : section.place
                ? section.place.country
                  ? t("map.label.placeInCountry", { place: section.place.name, country: section.place.country })
                  : section.place.name
                : section.day
                  ? formatDateWith(section.day, { dateStyle: "long" })
                  : t("map.label.noDate")}
        </Text>
      )}
      renderItem={({ item }) => (
        <Pressable
          testID={`map-list-item-${item.id}`}
          accessibilityRole="button"
          onPress={() => props.onOpen(item.id, item.kind)}
          className="flex-row items-center gap-3 border-b border-border px-5 py-3"
        >
          <Icon name={item.kind === "folder" ? "folder-outline" : "image-outline"} size={20} color={tokens.mutedForeground} />
          <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
            {item.name ?? ""}
          </Text>
        </Pressable>
      )}
    />
  );
}
