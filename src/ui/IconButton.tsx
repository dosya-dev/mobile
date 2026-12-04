import type { ReactNode } from "react";
import { Pressable, type PressableProps } from "react-native";
import { Icon, type IconName } from "@/ui/Icon";

/** The smallest target Apple and Android ask for, in points. */
export const MIN_TARGET = 44;

/**
 * An icon-only button. The label is required by its type: an icon has no text
 * for a screen reader to read, so an unlabelled one is just "button". The
 * touch area is grown with hitSlop (invisible) until it reaches 44pt for the
 * icon size given, so a small glyph is still easy to hit.
 */
export function IconButton(
  props: Omit<PressableProps, "children" | "accessibilityLabel" | "accessibilityRole"> & {
    accessibilityLabel: string;
    icon: IconName;
    color: string;
    /** Glyph size; also what the hitSlop is computed from. Default 22. */
    size?: number;
    className?: string;
    children?: ReactNode;
  },
) {
  const { icon, color, size = 22, children, hitSlop, ...rest } = props;
  const slop = hitSlop ?? Math.max(0, Math.ceil((MIN_TARGET - size) / 2));
  return (
    <Pressable accessibilityRole="button" hitSlop={slop} {...rest}>
      <Icon name={icon} size={size} color={color} />
      {children}
    </Pressable>
  );
}
