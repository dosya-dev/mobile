/**
 * Pure maths behind the photo viewer's pinch / double-tap zoom (ZoomableStage).
 *
 * The photo is scaled about the centre of its stage and then translated. Each
 * function is a worklet so the gesture callbacks can call it on the UI thread;
 * outside Reanimated they are plain functions, which is how the tests use them.
 */

export const MIN_SCALE = 1;
export const MAX_SCALE = 5;
/** Where a double-tap on a photo at 1x lands. */
export const DOUBLE_TAP_SCALE = 2.5;
/** Above this the photo counts as zoomed (the pager stops paging). */
export const ZOOMED_EPSILON = 1.01;

export function clampScale(scale: number): number {
  "worklet";
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * The furthest a photo scaled by `scale` about the centre may move along one
 * axis before its edge leaves the stage's edge: half of the overflow.
 */
export function maxOffset(size: number, scale: number): number {
  "worklet";
  return Math.max(0, (size * (scale - 1)) / 2);
}

export function clampOffset(offset: number, size: number, scale: number): number {
  "worklet";
  const max = maxOffset(size, scale);
  return Math.min(max, Math.max(-max, offset));
}

/**
 * The translation that keeps the point under a gesture's focal point fixed
 * while the scale goes from `fromScale` (at `fromOffset`) to `toScale`.
 * `focal` is measured from the stage's top-left, along one axis.
 */
export function offsetForFocal(focal: number, size: number, fromScale: number, fromOffset: number, toScale: number): number {
  "worklet";
  const fromCentre = focal - size / 2;
  // The content point under the finger, in unscaled coordinates about the centre.
  const content = (fromCentre - fromOffset) / fromScale;
  return fromCentre - content * toScale;
}

/**
 * A double-tap toggles: zoomed in -> back to fit; at fit -> DOUBLE_TAP_SCALE
 * centred on the tapped point, kept inside the stage.
 */
export function doubleTapTarget(
  tap: { x: number; y: number },
  stage: { width: number; height: number },
  current: { scale: number; x: number; y: number },
): { scale: number; x: number; y: number } {
  "worklet";
  if (current.scale > ZOOMED_EPSILON) return { scale: 1, x: 0, y: 0 };
  const scale = DOUBLE_TAP_SCALE;
  return {
    scale,
    x: clampOffset(offsetForFocal(tap.x, stage.width, current.scale, current.x, scale), stage.width, scale),
    y: clampOffset(offsetForFocal(tap.y, stage.height, current.scale, current.y, scale), stage.height, scale),
  };
}
