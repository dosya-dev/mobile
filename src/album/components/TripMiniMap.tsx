// The small route map in a Places card's corner: a still picture of the
// basemap (../tripSnapshot.ts) with the trip's stops as white dots joined by a
// green line in the order the trip reached them, like the web card
// (apps/web/src/components/album/trip-mini-map.tsx).
//
// Only trips with two or more stops get one: a lone dot on a box looks broken.
// Nothing shows until the picture is ready, and nothing at all when no picture
// can be made (no basemap, snapshot failed), so the card is never left with an
// empty box. Cards are virtualized, so asking on mount is asking when the card
// nears the screen. Decorative: the card's title already names the places.
import { memo, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import Svg, { Circle, Polyline } from "react-native-svg";
import { useColorTheme } from "@/theme/useColorTheme";
import { MINI_H, MINI_W, type LatLng } from "../miniMapFrame";
import { peekTripSnapshot, snapshotKey, tripSnapshot, type TripSnapshot } from "../tripSnapshot";

const usable = (s: LatLng) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude);

export const TripMiniMap = memo(function TripMiniMap({ stops }: { stops: readonly LatLng[] }) {
  const { scheme, tokens } = useColorTheme();
  const dark = scheme === "dark";
  const route = useMemo(() => stops.filter(usable), [stops]);
  const isRoute = route.length >= 2;
  const key = isRoute ? snapshotKey(route, dark) : null;
  const [state, setState] = useState<{ key: string | null; snap: TripSnapshot | null }>(() => ({
    key,
    snap: key ? peekTripSnapshot(key) ?? null : null,
  }));

  useEffect(() => {
    if (!key) return;
    let live = true;
    const ready = peekTripSnapshot(key);
    if (ready) {
      setState({ key, snap: ready });
      return;
    }
    setState({ key, snap: null });
    // A failed picture leaves the corner empty: the state is already null.
    tripSnapshot(route, dark).then(
      (snap) => { if (live) setState({ key, snap }); },
      () => {},
    );
    return () => { live = false; };
    // `route` follows `key`: the key is the stops and the theme.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const snap = state.key === key ? state.snap : null;
  if (!isRoute || !snap) return null;
  // Web's greens: the bright one on the dark map, the deeper one on the pale light map.
  const green = tokens.brandText;
  const line = snap.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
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
        <ExpoImage testID="trip-mini-map-picture" source={{ uri: snap.uri }} style={{ flex: 1 }} contentFit="cover" accessible={false} />
        <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" viewBox={`0 0 ${MINI_W} ${MINI_H}`} preserveAspectRatio="none">
          <Polyline testID="trip-mini-map-line" points={line} fill="none" stroke={green} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
          {snap.points.map((p, i) => (
            // rtl-ok: map, a stop's place on the map; maps never mirror
            <Circle key={i} testID="trip-mini-map-stop" cx={p.x} cy={p.y} r={10} fill="#ffffff" stroke={green} strokeWidth={6} />
          ))}
        </Svg>
      </View>
    </View>
  );
});
