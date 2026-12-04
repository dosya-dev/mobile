import { useEffect, type ReactNode } from "react";
import { Pressable, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { clampOffset, clampScale, doubleTapTarget, offsetForFocal, MAX_SCALE, ZOOMED_EPSILON } from "./zoomMath";

/**
 * One viewer page: a tap shows / hides the chrome, and a photo also zooms.
 *
 * Not zoomable (video, PDF, text...): the plain Pressable the viewer always
 * had. Zoomable (a photo or Live Photo): pinch zooms about the fingers (1-5x),
 * a drag moves the zoomed photo, a double-tap zooms to 2.5x on the tapped
 * point or back to fit, and a single tap - once a double-tap is ruled out -
 * still toggles the chrome. The photo viewer had no zoom at all before
 * (1.2.1 build 69 report).
 *
 * Screen readers: a non-zoomable page is NOT one accessible element. It holds
 * text, PDF pages, the password field, player controls, and a wrapping
 * Pressable would read all of it as one "Hide controls" button. The page is
 * left transparent and the chrome toggle is a magic tap (two-finger double
 * tap) on the page instead; the viewer also keeps its chrome on screen while
 * a screen reader runs. A zoomable photo is one element: an image named for
 * the file, with the toggle as its hint and its activation.
 *
 * The drag only activates while zoomed, so at fit a horizontal swipe still
 * reaches the pager; `onZoomChange` lets the pager stop paging while zoomed so
 * a drag pans the photo instead of changing it. `resetKey` (the file) returns
 * to fit whenever the page shows a different photo.
 */
export function ZoomableStage(props: {
  children: ReactNode;
  zoomable: boolean;
  onTap: () => void;
  onZoomChange?: (zoomed: boolean) => void;
  resetKey: string;
  /** What a tap does right now ("Hide controls" / "Show controls"). */
  accessibilityLabel: string;
  /** The photo's spoken name (the file name), zoomable pages only. */
  name?: string;
  testID?: string;
  className?: string;
  style?: { width: number };
}) {
  if (!props.zoomable) {
    return (
      <Pressable
        testID={props.testID}
        onPress={props.onTap}
        // Transparent to screen readers, so whatever the page holds stays
        // reachable; the toggle is the magic tap from anywhere inside it.
        accessible={false}
        onMagicTap={props.onTap}
        className={props.className}
        style={props.style}
      >
        {props.children}
      </Pressable>
    );
  }
  return <Zoomable {...props} />;
}

const ACTIVATE = [{ name: "activate" as const }];

function Zoomable(props: Parameters<typeof ZoomableStage>[0]) {
  const { onTap, onZoomChange, resetKey } = props;
  const width = useSharedValue(0);
  const height = useSharedValue(0);
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  // Values at the start of the current pinch / pan.
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const zoomed = useSharedValue(false);

  const reportZoom = (z: boolean) => onZoomChange?.(z);

  // A different photo on this page starts at fit.
  useEffect(() => {
    scale.value = 1;
    x.value = 0;
    y.value = 0;
    if (zoomed.value) {
      zoomed.value = false;
      onZoomChange?.(false);
    }
    // Shared values are stable; only the file changing should reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const settle = (s: number, nx: number, ny: number) => {
    "worklet";
    scale.value = withTiming(s, { duration: 200 });
    x.value = withTiming(nx, { duration: 200 });
    y.value = withTiming(ny, { duration: 200 });
    const z = s > ZOOMED_EPSILON;
    if (z !== zoomed.value) {
      zoomed.value = z;
      scheduleOnRN(reportZoom, z);
    }
  };

  const pinch = Gesture.Pinch()
    .onStart(() => {
      startScale.value = scale.value;
      startX.value = x.value;
      startY.value = y.value;
      if (!zoomed.value) {
        zoomed.value = true;
        scheduleOnRN(reportZoom, true);
      }
    })
    .onUpdate((e) => {
      // A little give past the limits while the fingers are down.
      const s = Math.min(MAX_SCALE * 1.2, Math.max(0.8, startScale.value * e.scale));
      scale.value = s;
      x.value = offsetForFocal(e.focalX, width.value, startScale.value, startX.value, s);
      y.value = offsetForFocal(e.focalY, height.value, startScale.value, startY.value, s);
    })
    .onEnd(() => {
      const s = clampScale(scale.value);
      settle(s, clampOffset(x.value, width.value, s), clampOffset(y.value, height.value, s));
    });

  const pan = Gesture.Pan()
    .averageTouches(true)
    .manualActivation(true)
    // Only a zoomed photo pans; at fit the touch stays with the pager's swipe.
    .onTouchesMove((_e, manager) => {
      if (scale.value > ZOOMED_EPSILON) manager.activate();
      else manager.fail();
    })
    .onStart(() => {
      startX.value = x.value;
      startY.value = y.value;
    })
    .onUpdate((e) => {
      x.value = clampOffset(startX.value + e.translationX, width.value, scale.value);
      y.value = clampOffset(startY.value + e.translationY, height.value, scale.value);
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e, success) => {
      if (!success) return;
      const target = doubleTapTarget(
        { x: e.x, y: e.y },
        { width: width.value, height: height.value },
        { scale: scale.value, x: x.value, y: y.value },
      );
      settle(target.scale, target.x, target.y);
    });

  const singleTap = Gesture.Tap()
    .withTestId("viewer-zoom-tap")
    .onEnd((_e, success) => {
      if (success) scheduleOnRN(onTap);
    });

  const gesture = Gesture.Race(Gesture.Simultaneous(pinch, pan), Gesture.Exclusive(doubleTap, singleTap));

  const photoStyle = useAnimatedStyle(() => ({
    // Pans the zoomed photo by the finger's own offset, not toward a layout side.
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }], // rtl-ok: physical geometry (the zoomed photo follows the finger, not a layout side)
  }));

  const onLayout = (e: LayoutChangeEvent) => {
    width.value = e.nativeEvent.layout.width;
    height.value = e.nativeEvent.layout.height;
  };

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        testID={props.testID}
        accessible
        accessibilityRole="image"
        accessibilityLabel={props.name ?? props.accessibilityLabel}
        accessibilityHint={props.name ? props.accessibilityLabel : undefined}
        // Screen readers activate instead of tapping: same chrome toggle.
        accessibilityActions={ACTIVATE}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === "activate") onTap(); }}
        onAccessibilityTap={onTap}
        onMagicTap={onTap}
        className={props.className}
        style={[props.style, { overflow: "hidden" }]}
        onLayout={onLayout}
      >
        <Animated.View testID="viewer-zoom-content" style={[{ flex: 1 }, photoStyle]}>
          {props.children}
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}
