import { Pressable, ScrollView, View } from "react-native";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/i18n/keys";

/** Photos, Albums, Places and Archive are views of this screen; People opens Personas. */
export type AlbumTab = "photos" | "albums" | "places" | "archive";
export type AlbumTabKey = AlbumTab | "people";

export const ALBUM_TABS: readonly { key: AlbumTabKey; label: MessageKey }[] = [
  { key: "photos", label: "common.label.photos" },
  { key: "albums", label: "album.label.albums" },
  { key: "people", label: "album.label.people" },
  { key: "places", label: "album.label.places" },
  { key: "archive", label: "album.label.archive" },
];

/**
 * The Album screen's top tabs: an underlined row, scrolling sideways when
 * the words are long (German, Finnish) rather than shrinking them.
 */
export function AlbumTabs({ active, onPick }: { active: AlbumTab; onPick: (key: AlbumTabKey) => void }) {
  const t = useT();
  return (
    <View className="border-b border-border">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" contentContainerClassName="px-3">
        {ALBUM_TABS.map((tab) => {
          const selected = tab.key === active;
          return (
            <Pressable
              key={tab.key}
              testID={`album-tab-${tab.key}`}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => onPick(tab.key)}
              className="min-h-[44px] items-center justify-center px-3"
            >
              <Text
                className={"text-[15px] " + (selected ? "text-foreground" : "text-muted-foreground")}
                style={{ fontFamily: selected ? fonts.bold : fonts.medium }}
              >
                {t(tab.label)}
              </Text>
              <View className={"absolute inset-x-3 bottom-0 h-[2px] rounded-full " + (selected ? "bg-foreground" : "bg-transparent")} />
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
