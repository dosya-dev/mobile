/**
 * The Memories strip at the top of Album > Photos: a horizontal row of
 * rounded cards (cover, title, date line). It shows only when there is at
 * least one card; while loading, after an error (a 429 included), with
 * Memories turned off or with nothing for today it draws nothing, so the
 * Photos tab looks as it did. A card opens the memory as a full-screen story
 * (/album/memory/[key]). Mirrors web's components/album/memories/memories-strip.tsx.
 */
import { Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { useRouter } from "expo-router";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { coverSource } from "../components/AlbumCard";
import { useMemories } from "../hooks";
import { memoryKeyLabel, memoryTitle } from "./memoryTitle";

/** Under this window height (an iPhone SE or a short Android), the cards shrink. */
const SMALL_SCREEN_HEIGHT = 700;
const CARD = { width: 120, height: 168 } as const;
const SMALL_CARD = { width: 96, height: 128 } as const;

export function MemoriesStrip({ wsId }: { wsId: string }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const { data } = useMemories(wsId);
  // On a short screen the strip takes far less of the Photos tab.
  const size = useWindowDimensions().height < SMALL_SCREEN_HEIGHT ? SMALL_CARD : CARD;
  const cards = data && !data.memories_off ? data.cards : [];
  if (cards.length === 0) return null;

  return (
    <View testID="memories-strip" className="pt-3">
      <Text accessibilityRole="header" className="px-4 pb-2 text-[17px] text-foreground" style={{ fontFamily: fonts.bold }}>
        {t("album.memories.title")}
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-3 px-4">
        {cards.map((c) => {
          const title = memoryTitle(c, t);
          return (
            <Pressable
              key={c.key}
              testID={`memory-card-${c.key}`}
              accessibilityRole="button"
              accessibilityLabel={t("album.memories.open", { title })}
              onPress={() => router.push({ pathname: "/album/memory/[key]", params: { key: c.key } })}
              className="overflow-hidden rounded-2xl bg-muted"
              style={({ pressed }) => ({ ...size, opacity: pressed ? 0.85 : 1 })}
            >
              {c.cover_file_id ? (
                <ExpoImage source={coverSource(c.cover_file_id)} style={{ width: "100%", height: "100%" }} contentFit="cover" cachePolicy="disk" recyclingKey={c.cover_file_id} />
              ) : (
                <View className="flex-1 items-center justify-center">
                  <Icon name="images-outline" size={28} color={tokens.mutedForeground} />
                </View>
              )}
              {/* Words on a dark band: white on any photo, in both themes. */}
              <View className="absolute inset-x-0 bottom-0 gap-0.5 bg-black/55 px-2.5 pb-2.5 pt-2">
                <Text className="text-[13px] leading-[17px] text-white" style={{ fontFamily: fonts.medium }} numberOfLines={2}>{title}</Text>
                <Text className="text-[11px] text-white/80" numberOfLines={1}>{memoryKeyLabel(c.key)}</Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
