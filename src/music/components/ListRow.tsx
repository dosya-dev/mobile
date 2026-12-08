import { memo, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { ListCover } from "./ListCover";

/** A playlist, album or artist row: cover, title, a subtitle line and an optional Downloaded mark. */
export const ListRow = memo(function ListRow({
  testID, coverIds, title, subtitle, onPress, downloaded = false, roundCover = false, trailing,
}: {
  testID: string;
  coverIds: string[];
  title: string;
  subtitle: string;
  onPress: () => void;
  downloaded?: boolean;
  roundCover?: boolean;
  trailing?: ReactNode;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={[title, subtitle, downloaded ? t("common.status.downloaded") : ""].filter(Boolean).join(", ")} onPress={onPress} className="min-h-[64px] flex-row items-center gap-3 px-4 py-2" style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      <ListCover fileIds={coverIds} size={52} round={roundCover} />
      <View className="min-w-0 flex-1">
        <Text className="text-[16px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
        <View className="flex-row items-center gap-1">
          {downloaded ? <Icon name="checkmark-circle" size={13} color={tokens.primaryText} /> : null}
          <Text className="min-w-0 shrink text-[13px] text-muted-foreground" numberOfLines={1}>{subtitle}</Text>
        </View>
      </View>
      {trailing ?? <Icon name="chevron-forward" size={18} color={tokens.mutedForeground} />}
    </Pressable>
  );
});
