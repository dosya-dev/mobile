import { ScrollView, Pressable } from "react-native";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";

export interface Segment<K extends string> { key: K; label: string }

/** The pill row under the Music header: one chip is active, a tap picks it. */
export function SegmentChips<K extends string>({ segments, active, onPick }: { segments: Segment<K>[]; active: K; onPick: (key: K) => void }) {
  const { tokens } = useColorTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingVertical: 8 }} className="grow-0">
      {segments.map((s) => {
        const on = s.key === active;
        return (
          <Pressable
            key={s.key}
            testID={`music-chip-${s.key}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onPick(s.key)}
            className="min-h-[36px] justify-center rounded-full px-4"
            style={{ backgroundColor: on ? tokens.primary : tokens.muted }}
          >
            <Text className="text-[14px]" style={{ color: on ? tokens.primaryForeground : tokens.foreground, fontFamily: fonts.medium }}>{s.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
