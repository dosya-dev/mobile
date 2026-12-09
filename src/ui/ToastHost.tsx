import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeInDown, FadeInUp, FadeOutDown, FadeOutUp, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { useTabBarState } from "@/orbit/tabBarState";
import { dismissToast, useToastStore } from "./toastStore";

/** Long enough to read a line, short enough not to be in the way of the next tap. */
export const TOAST_MS = 2600;
/** A longer message stays longer: this much per character past the first forty, up to TOAST_MAX_MS. */
const TOAST_MS_PER_CHAR = 45;
export const TOAST_MAX_MS = 7000;

/** With a screen reader on, a message stays at least this long (it is spoken, then perhaps found by swiping). */
export const TOAST_SCREEN_READER_MIN_MS = 10_000;
/** A message with a button (Undo, Open) stays at least this long: time to read it and reach the button. */
export const TOAST_ACTION_MIN_MS = 6000;

export function toastDuration(message: string, screenReader = false, hasAction = false): number {
  const text = Math.min(TOAST_MAX_MS, TOAST_MS + Math.max(0, message.length - 40) * TOAST_MS_PER_CHAR);
  const base = hasAction ? Math.max(TOAST_ACTION_MIN_MS, text) : text;
  // Reading it out takes longer than glancing at it, and reaching it by swipe
  // longer still: three times the time, never under ten seconds.
  return screenReader ? Math.max(TOAST_SCREEN_READER_MIN_MS, base * 3) : base;
}

/** Whether VoiceOver / TalkBack is on, kept current. */
function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isScreenReaderEnabled?.()
      // Starts off; only an actual "on" needs a render.
      .then((v) => { if (live && v) setOn(true); })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("screenReaderChanged", (v: boolean) => setOn(!!v));
    return () => { live = false; sub?.remove(); };
  }, []);
  return on;
}

/**
 * Draws the current confirmation (see toast()). One of these sits at the root
 * of the app, above every screen; it takes no touches except on the message
 * itself, which a tap dismisses.
 *
 * It rides above the tab bar's height whether or not the bar is on the screen
 * in front: the + button and a screen's own bottom actions live in that band,
 * and a message that covered them would be in the way of exactly the next
 * thing a person does after a move or a rename.
 *
 * A screen whose bottom edge is taken asks for the top instead (the store's
 * `top`): over the file viewer's sheet the message covered the file's name.
 */
export function ToastHost() {
  const t = useT();
  const { tokens } = useColorTheme();
  const insets = useSafeAreaInsets();
  const barHeight = useTabBarState((s) => s.barHeight);
  const current = useToastStore((s) => s.current);
  const top = useToastStore((s) => s.top);
  const atTop = top !== null;
  const reduced = useReducedMotion();
  const screenReader = useScreenReader();

  useEffect(() => {
    useToastStore.setState((s) => ({ hosts: s.hosts + 1 }));
    return () => useToastStore.setState((s) => ({ hosts: Math.max(0, s.hosts - 1) }));
  }, []);

  // Spoken once per message: Android reads the live region below by itself
  // (announcing as well read it twice on TalkBack); iOS needs to be told, and
  // queued so it does not cut off what VoiceOver was saying.
  useEffect(() => {
    if (!current || Platform.OS !== "ios") return;
    AccessibilityInfo.announceForAccessibilityWithOptions(current.message, { queue: true });
  }, [current]);

  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => dismissToast(current.id), toastDuration(current.message, screenReader, !!current.action));
    return () => clearTimeout(timer);
  }, [current, screenReader]);

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { justifyContent: atTop ? "flex-start" : "flex-end", alignItems: "center" }]}>
      {current ? (
        <Animated.View
          key={current.id}
          // It comes from the edge it sits near, and leaves the same way.
          entering={reduced ? undefined : (atTop ? FadeInUp : FadeInDown).duration(180)}
          exiting={reduced ? undefined : (atTop ? FadeOutUp : FadeOutDown).duration(140)}
          style={[
            { marginHorizontal: 16, maxWidth: 420 },
            atTop ? { marginTop: top } : { marginBottom: insets.bottom + barHeight + 28 },
          ]}
        >
          {current.action ? (
            // With a button the card is a row of two elements a screen reader
            // stops on (the message, then the button); one Pressable around
            // both would read as a single element and hide the button.
            <View testID="toast" style={[styles.card, { backgroundColor: tokens.foreground }]}>
              <Pressable
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                accessibilityLabel={current.message}
                accessibilityHint={t("common.close")}
                onPress={() => dismissToast(current.id)}
                style={styles.message}
              >
                <Icon name="checkmark-circle" size={18} color={tokens.background} />
                <Text style={[styles.text, { color: tokens.background }]} numberOfLines={3}>
                  {current.message}
                </Text>
              </Pressable>
              <Pressable
                testID="toast-action"
                accessibilityRole="button"
                accessibilityLabel={current.action.label}
                hitSlop={8}
                onPress={() => {
                  const run = current.action?.onPress;
                  dismissToast(current.id);
                  run?.();
                }}
                style={styles.action}
              >
                <Text style={[styles.actionText, { color: tokens.background }]}>{current.action.label}</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              testID="toast"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              accessibilityLabel={current.message}
              accessibilityHint={t("common.close")}
              onPress={() => dismissToast(current.id)}
              style={[
                styles.card,
                // The inverse of the screen behind it, so it reads as a layer
                // on top in both themes without a border or a heavy shadow.
                { backgroundColor: tokens.foreground },
              ]}
            >
              <Icon name="checkmark-circle" size={18} color={tokens.background} />
              <Text style={[styles.text, { color: tokens.background }]} numberOfLines={3}>
                {current.message}
              </Text>
            </Pressable>
          )}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  text: { flexShrink: 1, fontSize: 14, lineHeight: 19 },
  message: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 },
  action: { minHeight: 32, justifyContent: "center", paddingStart: 6 },
  actionText: { fontSize: 14, lineHeight: 19, fontFamily: fonts.medium, textDecorationLine: "underline" },
});
