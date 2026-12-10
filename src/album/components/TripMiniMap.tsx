// The small route map in a Places card's corner: the trip's stops as dots
// joined by a green line in the order the trip reached them, framed to the
// stops like the web card (apps/web/src/components/album/trip-mini-map.tsx).
// Web lays the line over a still picture of the basemap; a 2-up grid of
// native GL maps is too heavy for a phone, so here it is drawn as SVG on the
// card's muted surface. Decorative: the card's title already names the places.
import { memo, useMemo } from "react";
import { View } from "react-native";
import Svg, { Circle, Polyline } from "react-native-svg";
import { useColorTheme } from "@/theme/useColorTheme";

type Stop = { latitude: number; longitude: number };

/** The drawing's size; the corner box scales it (same as web's snapshot). */
export const MINI_W = 320;
export const MINI_H = 240;
const PADDING = 36;
/** No closer than web's snapshot zoom 11: one stop, or a stop's neighbours, still show some ground. */
const MAX_SCALE = 512 * 2 ** 11;
const MAX_LAT = 85.0511;

const mercX = (lng: number) => (lng + 180) / 360;
const mercY = (lat: number) => {
  const r = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
};

/**
 * Each stop's place in the MINI_W × MINI_H drawing, in stop order: Web
 * Mercator, framed to the stops' bounds with web's padding and zoom cap.
 * A route over the antimeridian takes the short way. Exported for the tests.
 */
export function miniMapPoints(stops: readonly Stop[]): { x: number; y: number }[] {
  const valid = stops.filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude));
  if (valid.length === 0) return [];
  let prev = valid[0].longitude;
  const world = valid.map((s) => {
    let lng = s.longitude;
    while (lng - prev > 180) lng -= 360;
    while (lng - prev < -180) lng += 360;
    prev = lng;
    return { x: mercX(lng), y: mercY(s.latitude) };
  });
  const xs = world.map((p) => p.x);
  const ys = world.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min((MINI_W - 2 * PADDING) / (maxX - minX || 1e-12), (MINI_H - 2 * PADDING) / (maxY - minY || 1e-12), MAX_SCALE);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return world.map((p) => ({ x: MINI_W / 2 + (p.x - cx) * scale, y: MINI_H / 2 + (p.y - cy) * scale }));
}

export const TripMiniMap = memo(function TripMiniMap({ stops }: { stops: readonly Stop[] }) {
  const { scheme, tokens } = useColorTheme();
  const points = useMemo(() => miniMapPoints(stops), [stops]);
  if (points.length === 0) return null;
  // Web's greens: the bright one on dark, the deeper one on light.
  const green = tokens.brandText;
  const dot = scheme === "dark" ? tokens.foreground : tokens.background;
  const line = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return (
    <View
      testID="trip-mini-map"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      // `end` is the trailing edge, so the map sits bottom-left in RTL, as on web.
      style={{
        position: "absolute", bottom: 10, end: 10, width: "36%", aspectRatio: 4 / 3, borderRadius: 12,
        borderWidth: 2, borderColor: tokens.background, backgroundColor: tokens.muted,
        shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 8 }, elevation: 6,
      }}
    >
      <View style={{ flex: 1, overflow: "hidden", borderRadius: 10 }}>
        <Svg width="100%" height="100%" viewBox={`0 0 ${MINI_W} ${MINI_H}`} preserveAspectRatio="none">
          {points.length > 1 ? (
            <Polyline testID="trip-mini-map-line" points={line} fill="none" stroke={green} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
          ) : null}
          {points.map((p, i) => (
            // rtl-ok: map, a stop's place on the map; maps never mirror
            <Circle key={i} testID="trip-mini-map-stop" cx={p.x} cy={p.y} r={10} fill={dot} stroke={green} strokeWidth={6} />
          ))}
        </Svg>
      </View>
    </View>
  );
});
