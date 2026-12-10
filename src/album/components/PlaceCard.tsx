import { memo } from "react";
import { Pressable, View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { PlaceTrip } from "../api";
import { tripRange, tripTitle } from "../places";
import { coverSource } from "./AlbumCard";
import { TripMiniMap } from "./TripMiniMap";

const NO_STOPS: never[] = [];

/**
 * One trip on the Places tab, drawn like an album card: a square 2×2
 * collage of up to four photos (one photo fills the square, two split it,
 * three put the first on the left), the places, then the dates and count.
 * A trip with two or more stops shows its route over a picture of the map
 * in the square's bottom-end corner, as on web.
 */
export const PlaceCard = memo(function PlaceCard({ trip, onPress }: { trip: PlaceTrip; onPress: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const title = tripTitle(trip, t);
  const range = tripRange(trip.from_day, trip.to_day, true);
  const count = t("album.label.countItems", { count: trip.count });
  const covers = trip.cover_file_ids.slice(0, 4);
  return (
    <Pressable
      testID={`place-card-${trip.id}`}
      accessibilityRole="button"
      accessibilityLabel={[title, count, range].join(", ")}
      onPress={onPress}
      className="flex-1"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <View className="aspect-square w-full overflow-hidden rounded-2xl bg-muted">
        {covers.length === 0 ? (
          <View className="flex-1 items-center justify-center">
            <Icon name="location-outline" size={30} color={tokens.mutedForeground} />
          </View>
        ) : (
          <Collage ids={covers} />
        )}
        {/* `stops` is absent from a response an older server sent. */}
        <TripMiniMap stops={trip.stops ?? NO_STOPS} />
      </View>
      <Text className="mt-2 text-[15px] text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={2}>{title}</Text>
      <Text className="mt-0.5 text-xs text-muted-foreground" numberOfLines={1}>{`${range} · ${count}`}</Text>
    </Pressable>
  );
});

function Cover({ id }: { id: string }) {
  return (
    <ExpoImage
      testID={`place-cover-${id}`}
      source={coverSource(id)}
      style={{ flex: 1 }}
      contentFit="cover"
      cachePolicy="disk"
      recyclingKey={id}
      accessible={false}
    />
  );
}

/** 1: full square. 2: two columns. 3: one tall left, two stacked right. 4: a 2×2 grid. 2px gaps. */
function Collage({ ids }: { ids: string[] }) {
  if (ids.length === 1) return <Cover id={ids[0]} />;
  if (ids.length === 2) {
    return (
      <View className="flex-1 flex-row" style={{ gap: 2 }}>
        <Cover id={ids[0]} />
        <Cover id={ids[1]} />
      </View>
    );
  }
  const right = ids.length === 3 ? [ids[1], ids[2]] : null;
  if (right) {
    return (
      <View className="flex-1 flex-row" style={{ gap: 2 }}>
        <Cover id={ids[0]} />
        <View className="flex-1" style={{ gap: 2 }}>
          <Cover id={right[0]} />
          <Cover id={right[1]} />
        </View>
      </View>
    );
  }
  return (
    <View className="flex-1" style={{ gap: 2 }}>
      <View className="flex-1 flex-row" style={{ gap: 2 }}>
        <Cover id={ids[0]} />
        <Cover id={ids[1]} />
      </View>
      <View className="flex-1 flex-row" style={{ gap: 2 }}>
        <Cover id={ids[2]} />
        <Cover id={ids[3]} />
      </View>
    </View>
  );
}
