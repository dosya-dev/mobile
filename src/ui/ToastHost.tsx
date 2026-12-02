import { useEffect } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeInDown, FadeInUp, FadeOutDown, FadeOutUp, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { useTabBarState } from "@/orbit/tabBarState";
import { dismissToast, useToastStore } from "./toastStore";

/** Long enough to read a line, short enough not to be in the way of the next tap. */
export const TOAST_MS = 2600;
/** A longer message stays longer: this much per character past the first forty, up to TOAST_MAX_MS. */
const TOAST_MS_PER_CHAR = 45;
export const TOAST_MAX_MS = 7000;

export function toastDuration(message: string): number {
  return Math.min(TOAST_MAX_MS, TOAST_MS + Math.max(0, message.length - 40) * TOAST_MS_PER_CHAR);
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

  useEffect(() => {
    useToastStore.setState((s) => ({ hosts: s.hosts + 1 }));
    return () => useToastStore.setState((s) => ({ hosts: Math.max(0, s.hosts - 1) }));
  }, []);

  useEffect(() => {
    if (!current) return;
    // Android reads the live region below; iOS needs to be told.
    AccessibilityInfo.announceForAccessibility(current.message);
    const timer = setTimeout(() => dismissToast(current.id), toastDuration(current.message));
    return () => clearTimeout(timer);
  }, [current]);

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
});
