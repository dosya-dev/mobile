import type { ReactNode } from "react";
import { View } from "react-native";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";

export function MusicEmpty({ testID, icon = "musical-notes", title, description, children }: { testID?: string; icon?: IconName; title: string; description?: string; children?: ReactNode }) {
  const { tokens } = useColorTheme();
  return (
    <View testID={testID} className="flex-1 items-center justify-center gap-3 px-8 py-12">
      <Icon name={icon} size={36} color={tokens.mutedForeground} />
      <Text className="text-center text-[17px] text-foreground" style={{ fontFamily: fonts.medium }}>{title}</Text>
      {description ? <Text className="text-center text-[14px] text-muted-foreground">{description}</Text> : null}
      {children}
    </View>
  );
}
