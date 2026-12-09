import { Pressable, View } from "react-native";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { LAYOUT_LABEL_KEY } from "@/album/layout";
import type { VaultAlbumLayout } from "./format.generated";

const ICON = { gallery: "grid-outline", story: "book-outline" } as const;

/** Gallery or Story, as two cards (the existing layout names). */
export function LayoutPicker({ value, onChange }: { value: VaultAlbumLayout; onChange(l: VaultAlbumLayout): void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  return (
    <View className="flex-row gap-3" accessibilityRole="radiogroup">
      {(["gallery", "story"] as const).map((l) => {
        const on = l === value;
        return (
          <Pressable
            key={l}
            testID={`vault-layout-${l}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => onChange(l)}
            className="flex-1 items-center gap-1.5 rounded-2xl border-2 bg-card py-4"
            style={{ borderColor: on ? tokens.primary : tokens.border }}
          >
            <Icon name={ICON[l]} size={24} color={on ? tokens.foreground : tokens.mutedForeground} />
            <Text className="text-[14px] text-foreground" style={{ fontFamily: on ? fonts.bold : fonts.medium }}>{t(LAYOUT_LABEL_KEY[l])}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
