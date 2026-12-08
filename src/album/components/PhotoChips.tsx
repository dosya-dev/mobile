import { Pressable, ScrollView } from "react-native";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/i18n/keys";
import type { LibraryFilter } from "@/library/api";

const CHIPS: readonly { key: LibraryFilter | null; label: MessageKey }[] = [
  { key: null, label: "common.label.all" },
  { key: "favourites", label: "common.label.favourites" },
  { key: "live", label: "album.label.live" },
  { key: "screenshots", label: "album.label.screenshots" },
];

/** The Photos tab's filter chips. One at a time; All clears the filter. */
export function PhotoChips({ value, onChange }: { value: LibraryFilter | null; onChange: (v: LibraryFilter | null) => void }) {
  const t = useT();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2 px-4 py-2.5">
      {CHIPS.map((c) => {
        const on = c.key === value;
        return (
          <Pressable
            key={c.key ?? "all"}
            testID={`album-chip-${c.key ?? "all"}`}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(c.key)}
            hitSlop={{ top: 6, bottom: 6 }}
            className={"h-8 justify-center rounded-full border px-3.5 " + (on ? "border-foreground bg-foreground" : "border-border bg-card")}
          >
            <Text className={"text-[13px] " + (on ? "text-background" : "text-foreground")} style={{ fontFamily: fonts.medium }}>
              {t(c.label)}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
