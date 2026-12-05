import { useState } from "react";
import { TextInput, View, type TextInputProps } from "react-native";
import { Text } from "@/ui/Text";
import { ALERT_A11Y, useAnnounce } from "@/ui/ErrorText";
import { useColorTheme } from "@/theme/useColorTheme";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import { inputStartAlign } from "@/lib/direction";
import { IconButton } from "@/ui/IconButton";

type ContentType = NonNullable<TextInputProps["textContentType"]>;
type AutoComplete = NonNullable<TextInputProps["autoComplete"]>;

/**
 * The autofill hints a field gets when its caller names none (WCAG 1.3.5): an
 * email keyboard is an email address, a secret is the account's current
 * password, a centred digit code is a one-time code (iOS offers the code from
 * Messages / Mail, Android from SMS). Anything else gets no hint.
 */
export function autofillDefaults(props: {
  keyboardType?: string;
  secureTextEntry?: boolean;
  mono?: boolean;
}): { textContentType?: ContentType; autoComplete?: AutoComplete } {
  if (props.secureTextEntry) return { textContentType: "password", autoComplete: "current-password" };
  if (props.keyboardType === "email-address") return { textContentType: "emailAddress", autoComplete: "email" };
  if (props.mono && props.keyboardType === "number-pad") return { textContentType: "oneTimeCode", autoComplete: "one-time-code" };
  return {};
}

export function TextField(props: {
  label?: string;
  value: string;
  onChangeText: (t: string) => void;
  secureTextEntry?: boolean;
  keyboardType?: "email-address" | "default" | "number-pad";
  autoCapitalize?: "none" | "sentences" | "characters";
  placeholder?: string;
  testID?: string;
  /**
   * Render the value as a literal machine value: mono face, wide tracking,
   * centred. For one-time codes and similar - not for prose, and not as a
   * "technical" costume.
   */
  mono?: boolean;
  maxLength?: number;
  /** The keyboard's action key, and what it does (a search field's "search"). */
  returnKeyType?: "done" | "search" | "go" | "next";
  onSubmitEditing?: () => void;
  /** iOS autofill kind. Defaults from keyboardType / secureTextEntry / mono (see autofillDefaults). */
  textContentType?: ContentType;
  /** Android autofill kind (and iOS 17+). Same defaults. */
  autoComplete?: AutoComplete;
  /** The field's name for assistive tech when there is no visible label (defaults to label). */
  accessibilityLabel?: string;
  /** Spoken after the field's name: what to type, when the label alone can't say. */
  hint?: string;
  /** A problem with what was typed: shown under the field, spoken when it appears and with the field. */
  error?: string | null;
}) {
  const { tokens } = useColorTheme();
  const t = useT();
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const isPassword = !!props.secureTextEntry;
  const defaults = autofillDefaults(props);
  const error = props.error || undefined;
  useAnnounce(error);
  const a11yHint = [error, props.hint].filter(Boolean).join(" ") || undefined;
  // Focus is shown as a 2px primary edge (WCAG 2.4.7 / 1.4.11: the resting edge is
  // input-border at 3:1, so the focused state needs a change you can see, not just a
  // caret). The 1px of extra border comes out of the padding so nothing moves.
  const focusStyle = focused
    ? {
        borderWidth: 2,
        borderColor: tokens.primary,
        paddingVertical: 11,
        // The code field's padding is physical, as above (digits always run left to right).
        // rtl-ok: centering
        ...(props.mono ? { paddingLeft: 7, paddingRight: 11 } : { paddingStart: 11, paddingEnd: isPassword ? 43 : 11 }),
      }
    : null;
  return (
    <View className="mb-4">
      {props.label ? (
        <Text className="mb-1 text-sm text-foreground" style={{ fontFamily: fonts.medium }}>
          {props.label}
        </Text>
      ) : null}
      <View className="relative justify-center">
        <TextInput
          testID={props.testID}
          className={
            "rounded-lg border border-input-border bg-card px-3 py-3 text-foreground" +
            (isPassword ? " pe-11" : "")
          }
          // fontSize is set here rather than via `text-base`: that class also sets
          // lineHeight (24), which clips descenders inside the padded input. Letting
          // the font pick its natural line height keeps the text fully visible.
          style={[
            props.mono
              ? {
                  fontFamily: fonts.mono,
                  fontSize: 22,
                  letterSpacing: 8,
                  textAlign: "center",
                  // letterSpacing adds its gap AFTER the last glyph too, so a
                  // centred string sits half a gap left of true centre. Push it
                  // back by the same amount rather than eyeballing the padding. The
                  // digits run left to right in every language, so this stays physical.
                  // rtl-ok: centering
                  paddingLeft: 8,
                }
              // Starts at the start edge on iOS in RTL (see inputStartAlign).
              : { fontFamily: fonts.regular, fontSize: 16, ...inputStartAlign() },
            focusStyle,
          ]}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          maxLength={props.maxLength}
          // The label above is a separate sibling Text - RN never associates it with
          // the input for assistive tech on its own, so without this the field has no
          // accessible name at all when a placeholder isn't also set.
          accessibilityLabel={props.accessibilityLabel ?? props.label}
          accessibilityHint={a11yHint}
          textContentType={props.textContentType ?? defaults.textContentType}
          autoComplete={props.autoComplete ?? defaults.autoComplete}
          placeholder={props.placeholder}
          placeholderTextColor={tokens.mutedForeground}
          value={props.value}
          onChangeText={props.onChangeText}
          secureTextEntry={isPassword && !visible}
          keyboardType={props.keyboardType ?? "default"}
          autoCapitalize={props.autoCapitalize ?? "sentences"}
          autoCorrect={false}
          returnKeyType={props.returnKeyType}
          onSubmitEditing={props.onSubmitEditing}
        />
        {isPassword ? (
          <IconButton
            testID={props.testID ? `${props.testID}-eye` : undefined}
            onPress={() => setVisible((v) => !v)}
            accessibilityLabel={visible ? t("common.accessibility.hidePassword") : t("common.accessibility.showPassword")}
            // 20pt icon + 12 each side: the 44pt target, without moving the eye.
            hitSlop={12}
            className="absolute end-3"
            icon={visible ? "eye-off" : "eye"}
            size={20}
            color={tokens.mutedForeground}
          />
        ) : null}
      </View>
      {error ? (
        <Text
          {...ALERT_A11Y}
          testID={props.testID ? `${props.testID}-error` : undefined}
          className="mt-1 text-xs text-destructive"
          style={{ fontFamily: fonts.regular }}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}
