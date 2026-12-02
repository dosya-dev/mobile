import { useCallback, useMemo } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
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
import { useT } from "@/lib/i18n";
import { byteCount } from "@/lib/format-locale";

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
      <Stack.Screen options={{ headerShown: true, title: t("map.heading.map") }} />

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
      ) : (
        <View className="flex-1">
          {/* Mounted once the basemap probe has settled: the style is chosen
              once, and a map told "no tiles" too early stayed tile-less. */}
          {basemapQ.isFetched ? (
            <NativeMap pins={pins} dark={dark} hasBasemap={basemapQ.data === true} fitKey={ws} onOpen={onOpen} />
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
