import { Pressable, View } from "react-native";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { LAYOUT_LABEL_KEY, type AlbumLayout } from "../layout";

export const KIND_ORDER: readonly AlbumLayout[] = ["gallery", "trip", "story", "board"];

const ICON = { gallery: "grid-outline", trip: "map-outline", story: "book-outline", board: "images-outline" } as const;

/** The mosaic drawn on a card: [column span, row span] per cell, in a 3 x 2 grid. */
const CELLS: Record<AlbumLayout, [number, number][]> = {
  gallery: [[1, 1], [1, 1], [1, 1], [1, 1], [1, 1], [1, 1]],
  trip: [[3, 1], [1, 1], [1, 1], [1, 1]],
  story: [[3, 1], [3, 1]],
  board: [[2, 2], [1, 1], [1, 1]],
};

function useKindText() {
  const t = useT();
  return (k: AlbumLayout) => ({
    name: t(LAYOUT_LABEL_KEY[k]),
    line: {
      gallery: t("album.description.kindGalleryLine"),
      trip: t("album.description.kindTripLine"),
      story: t("album.description.kindStoryLine"),
      board: t("album.description.kindBoardLine"),
    }[k],
  });
}

/** The longer line for a picked kind (the box under the cards). */
export function useKindMore() {
  const t = useT();
  return (k: AlbumLayout) => ({
    gallery: t("album.description.kindGalleryMore"),
    trip: t("album.description.kindTripMore"),
    story: t("album.description.kindStoryMore"),
    board: t("album.description.kindBoardMore"),
  }[k]);
}

function Preview({ kind }: { kind: AlbumLayout }) {
  const { tokens } = useColorTheme();
  const cells = CELLS[kind];
  // Rows of cells: a cell spanning 3 columns takes a row, a 2x2 block sits beside a stack of two.
  if (kind === "board") {
    return (
      <View className="h-[72px] flex-row gap-0.5 rounded-[9px] p-[5px]" style={{ backgroundColor: tokens.background }}>
        <View style={{ flex: 2, borderRadius: 3, backgroundColor: tokens.mutedForeground, opacity: 0.55 }} />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flex: 1, borderRadius: 3, backgroundColor: tokens.mutedForeground, opacity: 0.4 }} />
          <View style={{ flex: 1, borderRadius: 3, backgroundColor: tokens.mutedForeground, opacity: 0.7 }} />
        </View>
      </View>
    );
  }
  const wide = cells.filter(([c]) => c === 3);
  const rest = cells.filter(([c]) => c !== 3);
  const rows: number[][] = [];
  for (let i = 0; i < wide.length; i++) rows.push([3]);
  if (rest.length) {
    // Gallery: two rows of three. Trip: the map strip above, three cells below.
    const per = kind === "gallery" ? 3 : rest.length;
    for (let i = 0; i < rest.length; i += per) rows.push(rest.slice(i, i + per).map(() => 1));
  }
  return (
    <View className="h-[72px] gap-0.5 rounded-[9px] p-[5px]" style={{ backgroundColor: tokens.background }}>
      {rows.map((row, r) => (
        <View key={r} className="flex-1 flex-row gap-0.5">
          {row.map((_, c) => (
            <View
              key={c}
              style={{ flex: 1, borderRadius: 3, backgroundColor: kind === "trip" && r === 0 ? tokens.primary : tokens.mutedForeground, opacity: kind === "trip" && r === 0 ? 0.35 : 0.3 + ((r + c) % 3) * 0.2 }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * The four album kinds as one radio group: `cards` is the 2 x 2 grid with a
 * small preview (New album), `rows` is four rows with an icon and the one-liner
 * (Change kind).
 */
export function KindCards({ value, onChange, variant }: {
  value: AlbumLayout;
  onChange: (kind: AlbumLayout) => void;
  variant: "cards" | "rows";
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const text = useKindText();
  const cards = variant === "cards";
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t("album.label.albumKind")}
      className={cards ? "flex-row flex-wrap gap-2.5" : "gap-1.5"}
    >
      {KIND_ORDER.map((k) => {
        const on = k === value;
        const { name, line } = text(k);
        return cards ? (
          <Pressable
            key={k}
            testID={`kind-${k}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => onChange(k)}
            className="gap-2 rounded-[14px] bg-muted p-2"
            style={{ width: "48.5%", borderWidth: 2, borderColor: on ? tokens.foreground : "transparent" }}
          >
            <View>
              <Preview kind={k} />
              {on ? (
                <View className="absolute end-1.5 top-1.5 h-[18px] w-[18px] items-center justify-center rounded-full" style={{ backgroundColor: tokens.foreground }}>
                  <Icon name="checkmark" size={11} color={tokens.background} />
                </View>
              ) : null}
            </View>
            <View className="flex-row items-center gap-1.5">
              <Icon name={ICON[k]} size={15} color={tokens.foreground} />
              <Text className="min-w-0 flex-1 text-[15px] text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{name}</Text>
            </View>
            <Text className="text-xs leading-[17px] text-muted-foreground">{line}</Text>
          </Pressable>
        ) : (
          <Pressable
            key={k}
            testID={`kind-${k}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => onChange(k)}
            className="min-h-[64px] flex-row items-center gap-3 rounded-[14px] px-3.5 py-2.5"
            style={{ backgroundColor: on ? tokens.muted : "transparent", borderWidth: 2, borderColor: on ? tokens.foreground : "transparent" }}
          >
            <View className="h-10 w-10 items-center justify-center rounded-[11px] bg-muted">
              <Icon name={ICON[k]} size={20} color={tokens.foreground} />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-base text-foreground" style={{ fontFamily: fonts.bold }}>{name}</Text>
              <Text className="text-[13px] text-muted-foreground">{line}</Text>
            </View>
            <View className="h-[22px] w-[22px] items-center justify-center rounded-full" style={{ borderWidth: on ? 7 : 2, borderColor: on ? tokens.brand : tokens.inputBorder, backgroundColor: on ? tokens.background : "transparent" }} />
          </Pressable>
        );
      })}
    </View>
  );
}
