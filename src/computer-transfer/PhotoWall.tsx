import { memo, useEffect, useRef, type ReactNode } from "react";
import { Animated, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

const COLUMNS = 8;
const ROWS = 7;
export const WALL_TILES = COLUMNS * ROWS;
/** A photo that has not been sent yet. */
const WAITING = 0.22;

/**
 * Pictures from all through the library. While it is sent they come to full
 * colour one after the other, in step with the wall on the computer's screen.
 * The words and the progress bar say the same, so screen readers skip it.
 */
export function PhotoWall({ tiles, sent, children }: { tiles: string[]; sent: number; children?: ReactNode }) {
  const lit = Math.floor(Math.min(1, Math.max(0, sent)) * Math.min(tiles.length, WALL_TILES));
  return (
    <View style={{ alignSelf: "center", width: "100%", maxWidth: 440 }}>
      <View testID="photo-wall" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ gap: 4 }}>
        {Array.from({ length: ROWS }, (_, row) => (
          <View key={row} style={{ flexDirection: "row", gap: 4 }}>
            {Array.from({ length: COLUMNS }, (_, column) => {
              const i = row * COLUMNS + column;
              return <Tile key={i} src={tiles[i]} lit={i < lit} />;
            })}
          </View>
        ))}
      </View>
      {children ? (
        <View pointerEvents="box-none" style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }}>{children}</View>
      ) : null}
    </View>
  );
}

const Tile = memo(function Tile({ src, lit }: { src: string | undefined; lit: boolean }) {
  const still = useReducedMotion();
  const target = lit ? 1 : WAITING;
  const opacity = useRef(new Animated.Value(target)).current;
  useEffect(() => {
    if (still) { opacity.setValue(target); return; }
    const change = Animated.timing(opacity, { toValue: target, duration: 300, useNativeDriver: true });
    change.start();
    return () => change.stop();
  }, [opacity, still, target]);
  return (
    <View className="flex-1 overflow-hidden rounded-md border border-border" style={{ aspectRatio: 1 }}>
      {src === undefined ? null : src
        ? <Animated.Image source={{ uri: src }} resizeMode="cover" style={{ width: "100%", height: "100%", opacity }} />
        : <Animated.View className="bg-muted" style={{ flex: 1, opacity }} />}
    </View>
  );
});
