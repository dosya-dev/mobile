import type { AccessibilityActionEvent } from "react-native";
import { useT } from "@/lib/i18n";
import { formatDuration } from "@/files/format";

/** How far one VoiceOver / TalkBack swipe up or down moves the playhead. */
export const SEEK_STEP_S = 10;

/** Where a step from `position` lands, kept inside the track. */
export function seekStep(position: number, duration: number, direction: 1 | -1): number {
  return Math.max(0, Math.min(duration, position + direction * SEEK_STEP_S));
}

/**
 * Accessibility props for a tap-to-seek bar: an adjustable element named
 * "Playback position" whose value reads "1:23 of 4:05", and whose increment /
 * decrement (swipe up / down) seek ten seconds forward / back. A bar that
 * cannot seek yet (no duration) is adjustable with no actions, so it still
 * reports the position. Spread on the bar's Pressable.
 */
export function useSeekBarA11y(opts: {
  position: number;
  duration: number;
  onSeek: (seconds: number) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const { position, duration, onSeek } = opts;
  const canSeek = !opts.disabled && duration > 0;
  return {
    accessible: true,
    accessibilityRole: "adjustable" as const,
    accessibilityLabel: t("common.accessibility.playbackPosition"),
    accessibilityValue: {
      text:
        duration > 0
          ? t("common.accessibility.positionOfDuration", {
              position: formatDuration(Math.min(position, duration)),
              duration: formatDuration(duration),
            })
          : formatDuration(position),
    },
    accessibilityState: { disabled: !canSeek },
    accessibilityActions: canSeek ? [{ name: "increment" as const }, { name: "decrement" as const }] : [],
    onAccessibilityAction: (e: AccessibilityActionEvent) => {
      if (!canSeek) return;
      if (e.nativeEvent.actionName === "increment") onSeek(seekStep(position, duration, 1));
      else if (e.nativeEvent.actionName === "decrement") onSeek(seekStep(position, duration, -1));
    },
  };
}
