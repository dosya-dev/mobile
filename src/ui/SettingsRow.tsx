import type { ReactNode } from "react";
import { Pressable, Switch, View } from "react-native";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";

export type RowToggle = {
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
  /** testID of the inner Switch (screen tests fire valueChange on it). */
  testID?: string;
  /** Spoken after the label. Defaults to the row's description when it is plain text. */
  hint?: string;
};

/**
 * Props that take a Switch out of the accessibility tree: the row around it is
 * the one element a screen reader stops on (role switch, the row's label, its
 * checked state), so the bare Switch would only repeat "switch, off" with no
 * name.
 */
export const HIDDEN_SWITCH = { accessible: false, importantForAccessibility: "no" } as const;

/**
 * The whole of a row that carries a switch as ONE accessible element: role
 * switch, the row's label as its name, checked/disabled as its state. A tap
 * anywhere on the row flips it, as on iOS Settings. Children draw the row;
 * the Switch among them must spread HIDDEN_SWITCH.
 */
export function ToggleArea(props: {
  label: string;
  hint?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
  className?: string;
  testID?: string;
  children: ReactNode;
}) {
  return (
    <Pressable
      testID={props.testID}
      className={props.className}
      accessible
      accessibilityRole="switch"
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      accessibilityState={{ checked: props.value, disabled: !!props.disabled }}
      disabled={props.disabled}
      onPress={() => props.onValueChange(!props.value)}
    >
      {props.children}
    </Pressable>
  );
}

/** One row of a settings list: optional icon, label (+ description), and a right slot. */
export function SettingsRow(props: {
  icon?: IconName;
  label: string;
  description?: ReactNode;
  /** Current state shown before the chevron (e.g. "On", "System"), so the screen
   * reports the setting without a tap. */
  value?: string;
  right?: ReactNode;
  /** A switch at the end of the row. The row becomes one switch for assistive tech. */
  toggle?: RowToggle;
  onPress?: () => void;
  border?: boolean;
  testID?: string;
}) {
  const { tokens } = useColorTheme();
  const toggle = props.toggle;
  const showChevron = !!props.onPress && props.right === undefined && !toggle;

  const body = (
    <View className={"flex-row items-center gap-3 px-4 py-3" + (props.border ? " border-b border-border" : "")}>
      {props.icon ? <Icon name={props.icon} size={20} color={tokens.mutedForeground} /> : null}
      <View className="flex-1">
        <Text className="text-base text-foreground" style={{ fontFamily: fonts.regular }}>{props.label}</Text>
        {props.description ? (
          <Text className="mt-0.5 text-xs text-muted-foreground" style={{ fontFamily: fonts.regular }}>
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.value ? (
        <Text className="text-sm text-muted-foreground" style={{ fontFamily: fonts.regular }}>
          {props.value}
        </Text>
      ) : null}
      {props.right ?? null}
      {toggle ? (
        <Switch
          testID={toggle.testID}
          value={toggle.value}
          disabled={toggle.disabled}
          onValueChange={toggle.onValueChange}
          {...HIDDEN_SWITCH}
        />
      ) : null}
      {showChevron ? (
        <Icon
          testID={props.testID ? `${props.testID}-chevron` : undefined}
          name="chevron-forward"
          size={18}
          color={tokens.mutedForeground}
        />
      ) : null}
    </View>
  );

  if (toggle) {
    const hint = toggle.hint ?? (typeof props.description === "string" ? props.description : undefined);
    return (
      <ToggleArea
        testID={props.testID}
        label={props.label}
        hint={hint}
        value={toggle.value}
        onValueChange={toggle.onValueChange}
        disabled={toggle.disabled}
      >
        {body}
      </ToggleArea>
    );
  }
  if (!props.onPress) return <View testID={props.testID}>{body}</View>;
  return (
    <Pressable testID={props.testID} accessibilityRole="button" onPress={props.onPress}>
      {body}
    </Pressable>
  );
}
