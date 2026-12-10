import type { ReactNode } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/Icon";
import { useColorTheme } from "@/theme/useColorTheme";

/**
 * The pictures above Album's three intro slides, in the same panel, chip and
 * tile language as the Vault intro (src/vault/ui/onboarding/IntroArt.tsx) so
 * the two read as siblings. Drawn from views and icons so they follow the
 * theme and the layout direction. They are decoration: the slide's heading and
 * text carry the meaning, so each panel is hidden from screen readers.
 */
function Panel(props: { height: number; children: ReactNode; testID?: string }) {
  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="mx-5 overflow-hidden rounded-[28px] border border-border bg-card"
      style={{ height: props.height }}
    >
      {props.children}
    </View>
  );
}

// Stand-ins for photos: a coloured square with a sun and a hill.
const TONES = ["#f59e0b", "#60a5fa", "#34d399", "#f472b6"] as const;

function Swatch(props: { tone: string; size: number | `${number}%`; height?: number; radius?: number }) {
  const h = props.height ?? (typeof props.size === "number" ? props.size : 40);
  return (
    <View className="overflow-hidden" style={{ width: props.size, height: h, borderRadius: props.radius ?? 6, backgroundColor: props.tone }}>
      <View className="absolute rounded-full bg-white/70" style={{ end: "16%", top: "16%", width: h * 0.24, height: h * 0.24 }} />
      <View className="absolute rounded-full bg-black/15" style={{ start: "-10%", bottom: "-30%", width: "80%", height: "70%" }} />
    </View>
  );
}

function PhotoCard(props: { tone: string; rotate: string; style: object }) {
  return (
    <View
      className="absolute w-[124px] gap-2.5 rounded-2xl border border-border bg-background p-2.5"
      style={[props.style, { transform: [{ rotate: props.rotate }] }]}
    >
      <Swatch tone={props.tone} size="100%" height={76} radius={10} />
      <View className="h-1.5 w-3/5 rounded-full bg-border" />
    </View>
  );
}

/** Slide 1: two photos leaning on Album's tile. */
export function PhotosHomeArt(props: { height: number }) {
  const { tokens } = useColorTheme();
  return (
    <Panel height={props.height} testID="album-intro-art-home">
      <PhotoCard tone={TONES[0]} rotate="-9deg" style={{ start: 26, top: props.height * 0.14 }} />
      <PhotoCard tone={TONES[1]} rotate="8deg" style={{ end: 22, top: props.height * 0.1 }} />
      <View className="absolute inset-0 items-center justify-center" style={{ paddingTop: props.height * 0.12 }}>
        <View
          className="h-[148px] w-[148px] items-center justify-center rounded-[36px] bg-primary"
          style={{ shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 16, shadowOffset: { width: 0, height: 12 }, elevation: 8 }}
        >
          <View className="absolute inset-2 rounded-[29px] border border-primary-foreground/20" />
          <Icon name="images-outline" size={56} color={tokens.primaryForeground} />
        </View>
      </View>
    </Panel>
  );
}

/** Slide 2: this phone's photos going up to dosya. */
export function PhoneBackupArt(props: { height: number }) {
  const { tokens } = useColorTheme();
  const phone = Math.min(196, props.height - 70);
  return (
    <Panel height={props.height} testID="album-intro-art-backup">
      <View className="flex-1 flex-row items-center justify-center gap-6 px-[18px]">
        <View className="w-[112px] gap-2 overflow-hidden rounded-3xl border border-border bg-background px-2.5 py-3" style={{ height: phone }}>
          <View className="h-1 w-8 self-center rounded-full bg-border" />
          <View className="mt-2 flex-row flex-wrap gap-1.5">
            {Array.from({ length: 6 }, (_, i) => (
              <Swatch key={i} tone={TONES[i % TONES.length]} size={40} radius={6} />
            ))}
          </View>
        </View>
        <View className="items-center gap-2">
          <View className="h-11 w-11 items-center justify-center rounded-full bg-primary">
            <Icon name="cloud-upload-outline" size={20} color={tokens.primaryForeground} />
          </View>
          <Icon name="arrow-forward-outline" size={20} color={tokens.mutedForeground} />
        </View>
        <View className="h-[112px] w-[112px] items-center justify-center rounded-[28px] bg-primary">
          <View className="absolute inset-1.5 rounded-[23px] border border-primary-foreground/20" />
          <Icon name="images-outline" size={42} color={tokens.primaryForeground} />
        </View>
      </View>
    </Panel>
  );
}

/** Slide 3: a grid of loose photos, an arrow, and the album they land in. */
export function GooglePhotosMoveArt(props: { height: number }) {
  const { tokens } = useColorTheme();
  return (
    <Panel height={props.height} testID="album-intro-art-move">
      <View className="flex-1 flex-row items-center justify-between px-[18px]">
        <View className="w-[118px] flex-row flex-wrap gap-1.5 rounded-2xl border border-border bg-background p-2.5">
          {Array.from({ length: 9 }, (_, i) => (
            <Swatch key={i} tone={TONES[i % TONES.length]} size={28} radius={5} />
          ))}
        </View>
        <Icon name="arrow-forward-outline" size={22} color={tokens.mutedForeground} />
        <View className="w-[128px] gap-2 rounded-2xl bg-primary p-2.5">
          <Swatch tone={TONES[0]} size="100%" height={52} />
          <View className="flex-row gap-1">
            <View className="flex-1"><Swatch tone={TONES[2]} size="100%" height={34} /></View>
            <View className="flex-1"><Swatch tone={TONES[3]} size="100%" height={34} /></View>
          </View>
          <View className="flex-row items-center gap-1.5">
            <Icon name="images-outline" size={12} color={tokens.primaryForeground} />
            <View className="h-1.5 flex-1 rounded-full bg-primary-foreground/40" />
          </View>
        </View>
      </View>
    </Panel>
  );
}
