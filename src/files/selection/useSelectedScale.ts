import { useRef } from "react";
import { useAnimatedStyle, useReducedMotion, withSpring } from "react-native-reanimated";

const SPRING = { damping: 18, stiffness: 260 };
/** rounded-lg, the tile's resting corner. */
const REST_RADIUS = 8;
const SELECTED_RADIUS = 10;
const SELECTED_SCALE = 0.88;

/**
 * A selected grid tile's content shrinks to 0.88 with its corners rounding to
 * 10, on a spring. Reduce Motion: the corners still round, nothing scales.
 * `restRadius`: the tile's corner when not selected (a library photo tile is
 * square, 0; everything else is rounded-lg).
 */
/**
 * `itemKey` is for a tile that a recycling list re-points at another item
 * (pass the item's id): the change from one item's state to the next is then
 * applied at once, not sprung, so a tile never visibly shrinks or grows into
 * a photo it has only just been handed.
 */
export function useSelectedScale(selected: boolean, restRadius: number = REST_RADIUS, itemKey?: string) {
  const reduced = useReducedMotion();
  // A tile that has never been selected has nothing to animate from, and a
  // spring to the value it already holds is still an animation the UI thread
  // has to run: one per tile, for every tile a scrolling grid mounts. Springs
  // start with the first selection and stay on for the way back.
  const touched = useRef(false);
  const lastKey = useRef(itemKey);
  const swapped = lastKey.current !== itemKey;
  if (swapped) {
    lastKey.current = itemKey;
    touched.current = false;
  }
  if (selected) touched.current = true;
  const animate = touched.current && !swapped;
  const animated = useAnimatedStyle(() => {
    const radius = selected ? SELECTED_RADIUS : restRadius;
    if (reduced) return { borderRadius: radius, transform: [{ scale: 1 }] };
    // Same end state as the springs below, set at once.
    if (!animate) return { borderRadius: radius, transform: [{ scale: selected ? SELECTED_SCALE : 1 }] };
    return {
      borderRadius: withSpring(radius, SPRING),
      transform: [{ scale: withSpring(selected ? SELECTED_SCALE : 1, SPRING) }],
    };
  });
  // A tile that has never been selected gets a plain style. As an animated
  // one it moved nothing, but the animation library still re-applied it to
  // every tile on screen each time the list committed, which is most of what
  // the UI thread did in a scrolling grid on a Galaxy A06 (profiled 11-29).
  return touched.current ? animated : restStyle(restRadius);
}

const REST_STYLES = new Map<number, { borderRadius: number; transform: { scale: number }[] }>();
function restStyle(radius: number) {
  let style = REST_STYLES.get(radius);
  if (!style) {
    style = { borderRadius: radius, transform: [{ scale: 1 }] };
    REST_STYLES.set(radius, style);
  }
  return style;
}
