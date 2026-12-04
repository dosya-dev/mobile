import { View, type TextProps } from "react-native";
import { Text } from "@/ui/Text";
import { useAnnounce } from "@/ui/announce";
import { fonts } from "@/theme/fonts";

/**
 * What makes an error line speak when it appears: Android reads an assertive
 * live region by itself; iOS ignores live regions, so useAnnounce() tells
 * VoiceOver. Spread on the Text that holds the message.
 */
export const ALERT_A11Y = { accessibilityRole: "alert", accessibilityLiveRegion: "assertive" } as const;

export { useAnnounce };

/** An error line that is announced when it appears. Draws exactly as a plain Text with the same props. */
export function ErrorText(props: Omit<TextProps, "children"> & { className?: string; children: string | null | undefined }) {
  useAnnounce(props.children);
  return <Text {...ALERT_A11Y} {...props} />;
}

/** The form error box above auth and account forms (tinted destructive panel), announced when it appears. */
export function ErrorBanner(props: { message: string | null | undefined; testID?: string }) {
  useAnnounce(props.message);
  if (!props.message) return null;
  return (
    <View className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5">
      <Text {...ALERT_A11Y} className="text-sm text-destructive" style={{ fontFamily: fonts.regular }} testID={props.testID}>
        {props.message}
      </Text>
    </View>
  );
}
