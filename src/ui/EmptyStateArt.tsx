import { View } from "react-native";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";

/**
 * The picture above an empty or failed screen: two tilted cards leaning on the
 * big primary tile, in the panel, card and tile language of the Vault and
 * Album intros (src/vault/ui/onboarding/IntroArt.tsx,
 * src/album/components/IntroArt.tsx), so an empty screen reads as their
 * sibling. A failed load draws the same picture with a red "!" badge on the
 * tile's corner.
 *
 * Everything is drawn from views and theme tokens, so it follows the theme and
 * the layout direction (start/end, never left/right). It is decoration: the
 * heading next to it carries the meaning, so the whole picture is hidden from
 * screen readers.
 */

/** What the two cards hint at: photos, files (an icon and a line) or people/rows. */
export type EmptyStateCards = "photos" | "files" | "rows";

// Stand-ins for photos, the same tones the Album intro uses.
const TONES = ["#f59e0b", "#60a5fa"] as const;

/** At or above this panel height the big tile (128) is drawn, below it the small one (84). */
const BIG_PANEL = 200;

function CardBody({ cards, tone, scale }: { cards: EmptyStateCards; tone: string; scale: number }) {
  if (cards === "photos") {
    const h = Math.round(70 * scale);
    return (
      <View className="overflow-hidden rounded-[10px]" style={{ height: h, backgroundColor: tone }}>
        <View className="absolute rounded-full bg-white/70" style={{ end: "16%", top: "16%", width: h * 0.23, height: h * 0.23 }} />
        <View className="absolute rounded-full bg-black/15" style={{ start: "-10%", bottom: "-30%", width: "80%", height: "70%" }} />
      </View>
    );
  }
  if (cards === "rows") {
    const dot = Math.round(26 * scale);
    return (
      <>
        {[0, 1].map((i) => (
          <View key={i} className="flex-row items-center gap-2">
            <View className="rounded-full bg-muted" style={{ width: dot, height: dot }} />
            <View className="h-1.5 flex-1 rounded-full bg-border" />
          </View>
        ))}
      </>
    );
  }
  const box = Math.round(34 * scale);
  return (
    <>
      <View className="rounded-[9px] bg-muted" style={{ width: box, height: box }} />
      <View className="h-1.5 rounded-full bg-border" />
    </>
  );
}

function TiltedCard(props: { cards: EmptyStateCards; tone: string; rotate: string; scale: number; style: object }) {
  const width = Math.round(112 * props.scale);
  return (
    <View
      className="absolute gap-2 rounded-2xl border border-border bg-background p-2.5"
      style={[{ width }, props.style, { transform: [{ rotate: props.rotate }] }]}
    >
      <CardBody cards={props.cards} tone={props.tone} scale={props.scale} />
      <View className="h-1.5 w-3/5 rounded-full bg-border" />
    </View>
  );
}

/** The red "!" on the tile's top end corner. */
function ErrorBadge({ size, ring }: { size: number; ring: string }) {
  const { tokens } = useColorTheme();
  return (
    <View
      testID="empty-state-badge"
      className="absolute items-center justify-center rounded-full"
      style={{
        end: -size * 0.26,
        top: -size * 0.26,
        width: size,
        height: size,
        borderWidth: 3,
        borderColor: ring,
        backgroundColor: tokens.destructive,
      }}
    >
      <Text style={{ color: tokens.destructiveForeground, fontFamily: fonts.bold, fontSize: size * 0.5, lineHeight: size * 0.62 }}>!</Text>
    </View>
  );
}

/** The primary tile with its inner ring and icon; `size` is its side. */
function Tile({ icon, size, error, ring }: { icon: IconName; size: number; error?: boolean; ring: string }) {
  const { tokens } = useColorTheme();
  const radius = Math.round(size * 0.25);
  const inset = Math.max(4, Math.round(size * 0.055));
  return (
    <View
      className="items-center justify-center bg-primary"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        shadowColor: "#000",
        shadowOpacity: 0.2,
        shadowRadius: size * 0.11,
        shadowOffset: { width: 0, height: size * 0.09 },
        elevation: 8,
      }}
    >
      <View className="absolute border border-primary-foreground/20" style={{ top: inset, bottom: inset, start: inset, end: inset, borderRadius: radius - inset }} />
      <Icon name={icon} size={Math.round(size * 0.4)} color={tokens.primaryForeground} />
      {error ? <ErrorBadge size={size >= 100 ? 38 : 26} ring={ring} /> : null}
    </View>
  );
}

/**
 * The full picture panel. `height` decides the scale: 200 and up draws the big
 * tile and full-size cards, below that everything shrinks so a compact state
 * (a picker, a sheet, a list with a header) still fits.
 */
export function EmptyStateArt(props: {
  icon: IconName;
  cards?: EmptyStateCards;
  height: number;
  error?: boolean;
  testID?: string;
}) {
  const { tokens } = useColorTheme();
  const cards = props.cards ?? "files";
  const big = props.height >= BIG_PANEL;
  const scale = big ? 1 : 0.8;
  return (
    <View
      testID={props.testID ?? "empty-state-art"}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="overflow-hidden rounded-[28px] border border-border bg-card"
      style={{ height: props.height }}
    >
      <TiltedCard cards={cards} tone={TONES[0]} rotate="-9deg" scale={scale} style={{ start: 22, top: props.height * 0.14 }} />
      <TiltedCard cards={cards} tone={TONES[1]} rotate="8deg" scale={scale} style={{ end: 18, top: props.height * 0.08 }} />
      <View className="absolute inset-0 items-center justify-center" style={{ paddingTop: props.height * 0.12 }}>
        <Tile icon={props.icon} size={big ? 128 : 84} error={props.error} ring={tokens.card} />
      </View>
    </View>
  );
}

/**
 * The small picture for an inline card (a section inside a screen, such as
 * Memories on Album > Photos): two small tilted cards and a 60pt tile in a
 * 112pt square. Hidden from screen readers like the big one.
 */
export function EmptyStateMiniArt(props: { icon: IconName; cards?: EmptyStateCards; error?: boolean }) {
  const { tokens } = useColorTheme();
  const photos = (props.cards ?? "photos") === "photos";
  const card = (tone: string, rotate: string, style: object) => (
    <View
      className="absolute rounded-[10px] border border-border bg-background p-[5px]"
      style={[{ width: 54, height: 70 }, style, { transform: [{ rotate }] }]}
    >
      {photos ? (
        <View className="flex-1 rounded-md" style={{ backgroundColor: tone }} />
      ) : (
        <View className="flex-1 gap-1.5">
          <View className="h-5 w-5 rounded-md bg-muted" />
          <View className="h-1.5 rounded-full bg-border" />
          <View className="h-1.5 w-3/5 rounded-full bg-border" />
        </View>
      )}
    </View>
  );
  return (
    <View
      testID="empty-state-mini-art"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 112, height: 112 }}
    >
      {card(TONES[0], "-9deg", { start: 4, top: 14 })}
      {card(TONES[1], "8deg", { end: 4, top: 8 })}
      <View className="absolute inset-0 items-center justify-center" style={{ paddingTop: 16 }}>
        <Tile icon={props.icon} size={60} error={props.error} ring={tokens.card} />
      </View>
    </View>
  );
}
