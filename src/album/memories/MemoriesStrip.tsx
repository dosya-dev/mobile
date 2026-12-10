/**
 * The Memories strip at the top of Album > Photos: a horizontal row of
 * rounded cards (cover, title, date line). While loading it draws nothing.
 * With nothing for today, with Memories turned off, or after a failed read
 * (a 429 included) it draws a compact inline card in the empty-state style
 * (src/ui/EmptyState.tsx): "No memories today", "Memories are off" with Turn
 * on (/album/memories-settings), or "Couldn't load memories" with Try again.
 * A card opens the memory as a full-screen story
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
import { InlineEmptyState } from "@/ui/EmptyState";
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
  const { data, isError, refetch } = useMemories(wsId);
  // On a short screen the strip takes far less of the Photos tab.
  const size = useWindowDimensions().height < SMALL_SCREEN_HEIGHT ? SMALL_CARD : CARD;
  const cards = data && !data.memories_off ? data.cards : [];
  // Loading (or no workspace yet): nothing, so the Photos tab does not jump.
  if (!data && !isError) return null;
  if (cards.length === 0) {
    const state = isError || !data
      ? (
        <InlineEmptyState
          testID="memories-error"
          icon="sparkles"
          error
          title={t("album.memories.errorTitle")}
          body={t("album.memories.errorBody")}
          action={{ label: t("common.action.tryAgain"), onPress: () => void refetch() }}
        />
      ) : data.memories_off ? (
        <InlineEmptyState
          testID="memories-off"
          icon="sparkles"
          title={t("album.memories.offTitle")}
          body={t("album.memories.offBody")}
          action={{ label: t("album.memories.turnOn"), onPress: () => router.push("/album/memories-settings") }}
        />
      ) : (
        <InlineEmptyState
          testID="memories-empty"
          icon="sparkles"
          title={t("album.memories.emptyTitle")}
          body={t("album.memories.emptyBody")}
        />
      );
    return (
      <View testID="memories-state" className="gap-2.5 px-4 pt-3">
        <Text accessibilityRole="header" className="text-[17px] text-foreground" style={{ fontFamily: fonts.bold }}>
          {t("album.memories.title")}
        </Text>
        {state}
      </View>
    );
  }

  return (
    <View testID="memories-strip" className="pt-3">
      <Text accessibilityRole="header" className="px-4 pb-2 text-[17px] text-foreground" style={{ fontFamily: fonts.bold }}>
        {t("album.memories.title")}
      </Text>
      {/* A horizontal ScrollView grows by default and would take the whole
          Photos tab, pushing the chips and the timeline off screen. */}
      <ScrollView testID="memories-strip-row" horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerClassName="gap-3 px-4">
        {cards.map((c) => {
          const title = memoryTitle(c, t);
          return (
            <Pressable
              key={c.key}
              testID={`memory-card-${c.key}`}
              accessibilityRole="button"
              accessibilityLabel={t("album.memories.open", { title })}
              onPress={() => router.push({ pathname: "/album/memory/[key]", params: { key: c.key } })}
              // A plain style object: NativeWind drops a style function next to a
              // className, and the cards collapsed to zero width on a device.
              className="overflow-hidden rounded-2xl bg-muted active:opacity-85"
              style={size}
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
