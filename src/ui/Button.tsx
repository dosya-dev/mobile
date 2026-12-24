import { ActivityIndicator, Pressable } from "react-native";
import { Text } from "@/ui/Text";
import { useColorTheme } from "@/theme/useColorTheme";
import { fonts } from "@/theme/fonts";

export function Button(props: {
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  /** "brand": the green call to action (the paywall's Continue). */
  variant?: "primary" | "ghost" | "brand";
  testID?: string;
  /** Cuts a title that can be very long (one that quotes a folder's name). It is still spoken in full. */
  numberOfLines?: number;
  /** Spoken name when the title alone is not enough. Defaults to the title, also while loading. */
  accessibilityLabel?: string;
  /** Spoken after the name: what pressing does, when that is not obvious (a destructive confirm). */
  accessibilityHint?: string;
}) {
  const disabled = props.disabled || props.loading;
  const isGhost = props.variant === "ghost";
  const isBrand = props.variant === "brand";
  const { tokens } = useColorTheme();
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      // While loading the label is a spinner: keep the title as the name, and
      // say it is busy rather than leave an unnamed dimmed button.
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled: !!disabled, busy: !!props.loading }}
      disabled={disabled}
      onPress={props.onPress}
      className={
        (isGhost ? "bg-transparent" : isBrand ? "bg-brand" : "bg-primary") +
        // px-5 matters only where a Button is NOT stretched by its parent:
        // in a centred column or a row slot the Pressable shrinks to its label,
        // and without horizontal padding the text sat flush against both edges
        // (the reader's "Try again", Save-to's empty state, the workspace rows).
        // Stretched call sites are unaffected - the padding just sits inside.
        " rounded-lg px-5 py-3 items-center justify-center" +
        (disabled ? " opacity-60" : "")
      }
    >
      {props.loading ? (
        <ActivityIndicator {...(isBrand ? { color: tokens.brandForeground } : null)} />
      ) : (
        <Text
          numberOfLines={props.numberOfLines}
          className={(isGhost ? "text-primary" : isBrand ? "text-brand-foreground" : "text-primary-foreground") + " text-base"}
          style={{ fontFamily: fonts.medium }}
        >
          {props.title}
        </Text>
      )}
    </Pressable>
  );
}
