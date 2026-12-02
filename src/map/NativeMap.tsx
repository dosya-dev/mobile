import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NativeSyntheticEvent } from "react-native";
import {
  Camera,
  GeoJSONSource,
  Layer,
  Map,
  type CameraRef,
  type GeoJSONSourceRef,
  type LngLatBounds,
} from "@maplibre/maplibre-react-native";
import type { MapPin } from "./api";
import { buildMapStyle, FONT_MEDIUM, mapBackground } from "./mapStyle";

/**
 * Zoom past which the engine stops clustering and hands back raw points.
 *
 * Files that only have an IP-derived fallback coordinate all share the SAME
 * point, so a 2000-photo upload is 2000 identical coordinates: zooming can
 * never separate them. Tapping such a cluster opens the first photo instead
 * of zooming into a pile.
 */
export const CLUSTER_MAX_ZOOM = 16;

const PIN_COLOR = "#706E69";
/** Bounds narrower than this (degrees) are one place: centre on it, do not zoom to the limit. */
const ONE_PLACE = 0.02;

export interface PinFeatureProps {
  id: string;
  kind: "file" | "folder";
}

/** The pins as the GeoJSON the engine clusters. Exported for the tests. */
export function pinsToGeoJSON(pins: readonly MapPin[]): GeoJSON.FeatureCollection<GeoJSON.Point, PinFeatureProps> {
  const features = new Array<GeoJSON.Feature<GeoJSON.Point, PinFeatureProps>>(pins.length);
  for (let i = 0; i < pins.length; i++) {
    const p = pins[i];
    features[i] = {
      type: "Feature",
      properties: { id: p.id, kind: p.kind === "folder" ? "folder" : "file" },
      geometry: { type: "Point", coordinates: [p.longitude, p.latitude] },
    };
  }
  return { type: "FeatureCollection", features };
}

export type PinFrame =
  | { kind: "none" }
  | { kind: "point"; center: [number, number] }
  | { kind: "bounds"; bounds: LngLatBounds };

/** How to frame the pins: nothing, one place, or a box around them. Exported for the tests. */
export function framePins(pins: readonly MapPin[]): PinFrame {
  if (pins.length === 0) return { kind: "none" };
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const p of pins) {
    if (p.longitude < west) west = p.longitude;
    if (p.longitude > east) east = p.longitude;
    if (p.latitude < south) south = p.latitude;
    if (p.latitude > north) north = p.latitude;
  }
  if (east - west < ONE_PLACE && north - south < ONE_PLACE) {
    return { kind: "point", center: [(west + east) / 2, (south + north) / 2] };
  }
  return { kind: "bounds", bounds: [west, south, east, north] };
}

interface PressWithFeatures {
  features: GeoJSON.Feature[];
}

/**
 * Where the photos were taken, drawn by the platform's own map view.
 *
 * This replaced MapLibre GL JS inside a WebView: a second process, a megabyte
 * of JavaScript to parse on every open, and every pin serialised to source
 * text to cross into the page. Here the engine is native, clusters on its own
 * thread and draws on the GPU, and the pins are handed over as data.
 *
 * The screen (app/map.tsx) owns the data and the navigation; this owns only
 * the drawing. `fitKey` changes when the pins belong to a different workspace:
 * the map frames them once per key, so a refetch never drags someone who has
 * panned to a city back out to the whole library.
 */
export const NativeMap = memo(function NativeMap(props: {
  pins: readonly MapPin[];
  dark: boolean;
  hasBasemap: boolean;
  fitKey: string | null;
  onOpen: (id: string, kind: "file" | "folder") => void;
}) {
  const { pins, dark, hasBasemap, fitKey, onOpen } = props;
  const camera = useRef<CameraRef>(null);
  const source = useRef<GeoJSONSourceRef>(null);
  const [loaded, setLoaded] = useState(false);

  const style = useMemo(() => buildMapStyle(dark, hasBasemap), [dark, hasBasemap]);
  const data = useMemo(() => pinsToGeoJSON(pins), [pins]);
  const stroke = dark ? "#0f1720" : "#ffffff";

  const fittedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || pins.length === 0 || fittedFor.current === fitKey) return;
    fittedFor.current = fitKey;
    const frame = framePins(pins);
    if (frame.kind === "point") camera.current?.jumpTo({ center: frame.center, zoom: 12 });
    else if (frame.kind === "bounds") {
      camera.current?.fitBounds(frame.bounds, { padding: { top: 64, right: 48, bottom: 48, left: 48 }, duration: 0 });
    }
  }, [loaded, pins, fitKey]);

  const openFirstLeaf = useCallback(async (clusterId: number) => {
    try {
      const leaves = await source.current?.getClusterLeaves(clusterId, 1, 0);
      const first = leaves?.[0]?.properties as PinFeatureProps | undefined;
      if (first?.id) onOpen(first.id, first.kind === "folder" ? "folder" : "file");
    } catch {
      /* a cluster that has dissolved since the tap has nothing to open */
    }
  }, [onOpen]);

  const onPress = useCallback((e: NativeSyntheticEvent<PressWithFeatures>) => {
    const feature = e.nativeEvent.features?.[0];
    if (!feature) return;
    const p = (feature.properties ?? {}) as Partial<PinFeatureProps> & { cluster?: boolean; cluster_id?: number };
    if (!p.cluster) {
      if (p.id) onOpen(p.id, p.kind === "folder" ? "folder" : "file");
      return;
    }
    const clusterId = Number(p.cluster_id);
    const center = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
    void (async () => {
      let zoom = NaN;
      try {
        zoom = (await source.current?.getClusterExpansionZoom(clusterId)) ?? NaN;
      } catch {
        /* handled below */
      }
      // Past the clustering ceiling the members share one coordinate, so
      // zooming in only shows a pile of stacked dots. Open the photo instead.
      if (!Number.isFinite(zoom) || zoom > CLUSTER_MAX_ZOOM) {
        await openFirstLeaf(clusterId);
        return;
      }
      camera.current?.easeTo({ center, zoom, duration: 350 });
    })();
  }, [onOpen, openFirstLeaf]);

  return (
    <Map
      testID="map-native"
      style={{ flex: 1, backgroundColor: mapBackground(dark) }}
      mapStyle={style}
      // A phone map that can tilt and spin is one you knock askew by accident,
      // and pitch would make the flat circles hover off their points.
      touchRotate={false}
      touchPitch={false}
      compass={false}
      logo={false}
      onDidFinishLoadingMap={() => setLoaded(true)}
    >
      <Camera ref={camera} initialViewState={{ center: [0, 20], zoom: 1 }} />
      <GeoJSONSource
        ref={source}
        id="pins"
        data={data}
        cluster
        clusterRadius={60}
        clusterMaxZoom={CLUSTER_MAX_ZOOM}
        onPress={onPress}
      >
        <Layer
          id="pin-clusters"
          type="circle"
          filter={["has", "point_count"]}
          paint={{
            "circle-color": PIN_COLOR,
            "circle-stroke-color": stroke,
            "circle-stroke-width": 2,
            // Bigger groups read as bigger dots even before the number is legible.
            "circle-radius": ["step", ["get", "point_count"], 15, 10, 18, 100, 21, 1000, 25],
          }}
        />
        <Layer
          id="pin-counts"
          type="symbol"
          filter={["has", "point_count"]}
          layout={{
            "text-field": ["get", "point_count_abbreviated"],
            "text-font": [FONT_MEDIUM],
            "text-size": 12,
            // The number belongs to its circle: never drop or shift it to
            // avoid a neighbour, or counts end up on the wrong cluster.
            "text-allow-overlap": true,
            "text-ignore-placement": true,
          }}
          paint={{ "text-color": "#ffffff" }}
        />
        <Layer
          id="pin-dots"
          type="circle"
          filter={["!", ["has", "point_count"]]}
          paint={{
            "circle-color": PIN_COLOR,
            "circle-stroke-color": stroke,
            "circle-stroke-width": 2,
            "circle-radius": 7,
          }}
        />
      </GeoJSONSource>
    </Map>
  );
});
