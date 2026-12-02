import { useEffect, useMemo, type ReactNode } from "react";
import { BackHandler, Platform, View, useWindowDimensions } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import { layoutIsRtl } from "@/lib/direction";
import { useFilesMenu } from "./menuStore";
import { useFilesInteraction } from "./interactionStore";
import { EDGE_ZONE, MENU_WIDTH, shouldOpen, useFilesMenuProgress } from "./menuMotion";

function endDrag(willOpen: boolean) {
  const s = useFilesMenu.getState();
  // One update: `open` and `dragging` land together, so the menu springs on
  // from where the finger left it (or falls closed) without a frame between.
  useFilesMenu.setState({ dragging: false, open: willOpen ? true : s.open });
}

/**
 * How long after a touch lands in the edge strip a back action still counts
 * as that touch. The system fires back when the finger lifts, so this only
 * has to outlast one swipe.
 */
export const EDGE_BACK_WINDOW_MS = 1500;

/** When a finger last came down in the edge strip (ms epoch), 0 for never. */
let edgeTouchAt = 0;
function markEdgeTouch() { edgeTouchAt = Date.now(); }
function clearEdgeTouch() { edgeTouchAt = 0; }

/**
 * Android's back action on the Files root: true when it was the edge swipe
 * for the menu and has been spent opening it.
 *
 * With gesture navigation a swipe in from the screen's edge IS the system's
 * back gesture. The system takes the touch away from the app, so the pan
 * below never activates, and then sends back - which on the stack's root
 * leaves the app. Pulling the menu out closed the app instead (reproduced on
 * a Galaxy A06, 11-27). The pan still sees the finger come down, so a back
 * that follows a touch in the strip is read as what the user was doing:
 * opening the menu. Any other back is left alone and leaves the app as before.
 */
export function backOpensMenu(now: number = Date.now()): boolean {
  if (edgeTouchAt === 0 || now - edgeTouchAt > EDGE_BACK_WINDOW_MS) return false;
  edgeTouchAt = 0;
  useFilesMenu.setState({ dragging: false, open: true });
  return true;
}

/** Test seam: pretend a finger came down in the strip at `at`. */
export function __setEdgeTouchForTest(at: number) { edgeTouchAt = at; }

/**
 * Wraps the Files root: a pan that can only begin in the 24 pt strip at the
 * menu's edge (via hitSlop, so no view covers the list) pulls the menu out
 * under the finger. Off while the browser is selecting or dragging a file.
 * The Files root is the stack root, so this never meets the iOS back swipe.
 */
export function MenuEdgeSwipe({ children }: { children: ReactNode }) {
  const busy = useFilesInteraction((s) => s.busy);
  const open = useFilesMenu((s) => s.open);
  const setDragging = useFilesMenu((s) => s.setDragging);
  const progress = useFilesMenuProgress();
  const { width: screenW } = useWindowDimensions();
  const width = MENU_WIDTH(screenW);
  const sign = layoutIsRtl() ? -1 : 1;

  // See backOpensMenu. Only while this screen is the one in front and the
  // menu is closed (open, the menu owns back and closes itself).
  const focused = useIsFocused();
  useEffect(() => {
    if (Platform.OS !== "android" || !focused || open || busy) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => backOpensMenu());
    return () => sub.remove();
  }, [focused, open, busy]);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!busy && !open)
        // rtl-ok: mirrored (the strip is on the left in LTR, on the right in RTL)
        .hitSlop(sign > 0 ? { left: 0, width: EDGE_ZONE } : { right: 0, width: EDGE_ZONE })
        // Only a move away from the edge starts it; a vertical move lets the list scroll.
        .activeOffsetX(sign > 0 ? [-10000, 10] : [-10, 10000])
        .failOffsetY([-15, 15])
        // The finger is down in the strip, whatever becomes of the pan.
        .onBegin(() => {
          runOnJS(markEdgeTouch)();
        })
        .onStart(() => {
          // The pan has the touch, so no back is coming for it.
          runOnJS(clearEdgeTouch)();
          runOnJS(setDragging)(true);
        })
        .onUpdate((e) => {
          progress.value = Math.min(1, Math.max(0, (e.translationX * sign) / width));
        })
        // onFinalize, not onEnd: it also runs when the pan is cancelled, so
        // `dragging` can never be left on. It also runs for a pan that only
        // began and then failed (a vertical scroll flick from the strip):
        // that one must never open the menu, whatever its velocity.
        .onFinalize((e, success) => {
          runOnJS(endDrag)(success && shouldOpen(e.translationX * sign, e.velocityX * sign, width));
        })
        .withTestId("files-menu-edge"),
    [busy, open, sign, width, progress, setDragging],
  );

  return (
    <GestureDetector gesture={gesture}>
      <View className="flex-1" collapsable={false}>
        {children}
      </View>
    </GestureDetector>
  );
}
