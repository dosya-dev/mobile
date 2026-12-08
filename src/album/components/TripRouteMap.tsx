import { memo, useMemo } from "react";
import { View } from "react-native";
import { Camera, GeoJSONSource, Layer, Map, type InitialViewState } from "@maplibre/maplibre-react-native";
import { useQuery } from "@tanstack/react-query";
import { hasBasemap } from "@/map/api";
import { buildMapStyleNoLabels, FONT_MEDIUM, mapBackground } from "@/map/mapStyle";
import { framePins } from "@/map/NativeMap";
import { useColorTheme } from "@/theme/useColorTheme";

export interface RouteStop {
  name: string;
  latitude: number;
  longitude: number;
}

export const ROUTE_MAP_HEIGHT = 210;
const EDGE = 40;

/** The route as one line through the stops, in order. Exported for the tests. */
export function routeLine(stops: readonly RouteStop[]): GeoJSON.Feature<GeoJSON.LineString> {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: stops.map((s) => [s.longitude, s.latitude]) } };
}

/** The stops as numbered points: `n` is the place's number on the list below the map. */
export function routeStopsGeoJSON(stops: readonly RouteStop[]): GeoJSON.FeatureCollection<GeoJSON.Point, { n: string; name: string }> {
  return {
    type: "FeatureCollection",
    features: stops.map((s, i) => ({ type: "Feature", properties: { n: String(i + 1), name: s.name }, geometry: { type: "Point", coordinates: [s.longitude, s.latitude] } })),
  };
}

/**
 * A Trip album's route: a line through its places in the order the photos
 * reached them, each a numbered dot with its name. A picture, not a map to
 * explore: it sits inside the album's scrolling list, so it takes no touches
 * (a pan here would fight the list's scroll). The numbered sections under it
 * carry the same numbers, for anyone who cannot see the map.
 */
export const TripRouteMap = memo(function TripRouteMap({ stops }: { stops: readonly RouteStop[] }) {
  const { scheme, tokens } = useColorTheme();
  const dark = scheme === "dark";
  // Same key as the Map screen, so one check serves both.
  const basemap = useQuery({ queryKey: ["map-basemap"], queryFn: hasBasemap, staleTime: 5 * 60_000 });
  const style = useMemo(() => buildMapStyleNoLabels(dark, basemap.data === true), [dark, basemap.data]);
  const line = useMemo(() => routeLine(stops), [stops]);
  const points = useMemo(() => routeStopsGeoJSON(stops), [stops]);
  const view = useMemo<InitialViewState>(() => {
    const frame = framePins(stops.map((s, i) => ({ id: String(i), kind: "file", source: null, latitude: s.latitude, longitude: s.longitude })));
    if (frame.kind === "bounds") return { bounds: frame.bounds, padding: { top: EDGE, right: EDGE, bottom: EDGE + 12, left: EDGE } };
    if (frame.kind === "point") return { center: frame.center, zoom: 10 };
    return { center: [0, 20], zoom: 1 };
  }, [stops]);

  return (
    <View
      testID="trip-map"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="mx-4 overflow-hidden rounded-[18px]"
      style={{ height: ROUTE_MAP_HEIGHT, backgroundColor: mapBackground(dark) }}
    >
      <Map
        testID="map-native"
        style={{ flex: 1, backgroundColor: mapBackground(dark) }}
        mapStyle={style}
        dragPan={false}
        touchZoom={false}
        doubleTapZoom={false}
        doubleTapHoldZoom={false}
        touchRotate={false}
        touchPitch={false}
        compass={false}
        logo={false}
      >
        {/* Keyed by the stops: a changed route frames itself again. */}
        <Camera key={points.features.map((f) => f.geometry.coordinates.join(",")).join(";")} initialViewState={view} />
        <GeoJSONSource id="trip-route" data={line}>
          <Layer
            id="trip-route-line"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={{ "line-color": tokens.brand, "line-width": 3 }}
          />
        </GeoJSONSource>
        <GeoJSONSource id="trip-stops" data={points}>
          <Layer
            id="trip-stop-dots"
            type="circle"
            paint={{ "circle-color": tokens.foreground, "circle-radius": 12, "circle-stroke-color": tokens.brand, "circle-stroke-width": 3 }}
          />
          <Layer
            id="trip-stop-numbers"
            type="symbol"
            layout={{ "text-field": ["get", "n"], "text-font": [FONT_MEDIUM], "text-size": 12, "text-allow-overlap": true, "text-ignore-placement": true }}
            paint={{ "text-color": tokens.background }}
          />
          <Layer
            id="trip-stop-names"
            type="symbol"
            layout={{ "text-field": ["get", "name"], "text-font": [FONT_MEDIUM], "text-size": 11.5, "text-anchor": "top", "text-offset": [0, 1.4], "text-optional": true }}
            paint={{ "text-color": tokens.foreground, "text-halo-color": tokens.background, "text-halo-width": 1.5 }}
          />
        </GeoJSONSource>
      </Map>
    </View>
  );
});
