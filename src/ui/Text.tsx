import { useSyncExternalStore, type Ref } from "react";
import { AccessibilityInfo, Platform, Text as RNText, StyleSheet, type TextProps } from "react-native";
import { fonts } from "@/theme/fonts";
import { currentLocale } from "@/lib/i18n";
import { layoutIsRtl } from "@/lib/direction";

const ALIGN_CLASS = /(^|\s)text-(left|center|right|justify|start|end)(\s|$)/;
const TRACKING_CLASS = /(^|\s)tracking-/;
const SIZE_CLASS: Record<string, number> = { xl: 20, "2xl": 24, "3xl": 30, "4xl": 36, "5xl": 48, "6xl": 60 };

/** The font size a Text will render at, from its style or its `text-*` class. */
function fontSizeOf(flatSize: unknown, className?: string): number | undefined {
  if (typeof flatSize === "number") return flatSize;
  if (!className) return undefined;
  const px = /(?:^|\s)text-\[(\d+(?:\.\d+)?)px\](?:\s|$)/.exec(className);
  if (px) return Number(px[1]);
  const named = /(?:^|\s)text-(xl|[2-6]xl)(?:\s|$)/.exec(className);
  return named ? SIZE_CLASS[named[1]] : undefined;
}

/**
 * Display tracking for large text. SF Pro tightens itself as it grows (optical
 * sizing); Space Grotesk does not, so titles set at its default spacing read
 * loose. Body sizes stay at 0, where tight tracking hurts reading. RN takes
 * points, not em, so the ratio is turned into points for the size.
 */
export function displayTracking(size: number | undefined): number {
  if (!size || size < 20) return 0;
  const ratio = size >= 40 ? -0.03 : size >= 30 ? -0.025 : size >= 24 ? -0.02 : -0.01;
  return Math.round(size * ratio * 100) / 100;
}

/** Scripts whose glyphs are not set closer at display sizes (CJK, Thai), or that join (Arabic, Persian). */
const NO_DISPLAY_TRACKING = /^(ar|fa|ja|ko|th|zh)(-|$)/;

type Props = TextProps & { className?: string; ref?: Ref<RNText> };

/**
 * iOS "Bold Text" (Settings > Accessibility > Display & Text Size). The system
 * emboldens its own fonts, never a bundled one, so the app's Space Grotesk
 * stayed thin for people who turned it on. One subscription for the whole
 * app, read by every Text through useSyncExternalStore.
 */
let boldText = false;
let boldSubscribed = false;
const boldListeners = new Set<() => void>();

function setBoldText(on: boolean): void {
  if (on === boldText) return;
  boldText = on;
  boldListeners.forEach((l) => l());
}

function subscribeBoldText(listener: () => void): () => void {
  if (!boldSubscribed && Platform.OS === "ios") {
    boldSubscribed = true;
    try {
      void AccessibilityInfo.isBoldTextEnabled?.().then((on) => setBoldText(!!on)).catch(() => {});
      AccessibilityInfo.addEventListener?.("boldTextChanged", (on) => setBoldText(!!on));
    } catch {
      // No accessibility module (a test environment): stay at the regular weights.
    }
  }
  boldListeners.add(listener);
  return () => { boldListeners.delete(listener); };
}

const readBoldText = () => boldText;

/** One weight heavier for Bold Text: regular -> medium -> bold. Mono and other families stay. */
export function boldStep(family: string): string {
  if (family === fonts.regular) return fonts.medium;
  if (family === fonts.medium) return fonts.bold;
  return family;
}

/** Test seam: what the Bold Text listener would set. */
export function __setBoldTextForTest(on: boolean): void {
  setBoldText(on);
}

/**
 * Text that renders in Space Grotesk - the same family the web app uses.
 *
 * Why a wrapper: React Native doesn't cascade `fontFamily`, so there is no global
 * default - every Text must name its family. And because RN can't synthesise a
 * weight from a single-weight face (@expo-google-fonts registers each weight as its
 * own family), the weight has to be resolved to a concrete family name.
 *
 * The weight is read from whichever form is available: a `font-*` utility on the
 * className, or the resolved `fontWeight` if NativeWind already turned className
 * into a style. An explicit `fontFamily` from the caller always wins (e.g. the
 * Space Mono wordmark).
 */
function familyForWeight(weight?: string | number): string {
  const w = String(weight ?? "400");
  if (w === "bold" || w === "700" || w === "800" || w === "900") return fonts.bold;
  if (w === "500" || w === "600") return fonts.medium;
  return fonts.regular;
}

function familyForClassName(className: string): string | null {
  if (/\bfont-(bold|extrabold|black)\b/.test(className)) return fonts.bold;
  if (/\bfont-(medium|semibold)\b/.test(className)) return fonts.medium;
  return null;
}

export function Text({ className, style, ...rest }: Props) {
  const bold = useSyncExternalStore(subscribeBoldText, readBoldText, readBoldText);
  const flat = (StyleSheet.flatten(style) ?? {}) as {
    fontFamily?: string; fontWeight?: string | number; textAlign?: string; fontSize?: number; letterSpacing?: number;
  };
  const resolved =
    flat.fontFamily ??
    (className ? familyForClassName(className) : null) ??
    familyForWeight(flat.fontWeight);
  const family = bold ? boldStep(resolved) : resolved;

  // Family first so an explicit caller style still overrides it. Arabic and
  // Persian letters join, so tracking would break the words apart: it goes
  // last and wins. No subscription: a direction change reloads the app, and a
  // he/ar/fa switch re-renders every text anyway. Hebrew keeps its tracking.
  const locale = currentLocale();
  const joined = locale === "ar" || locale === "fa";
  // iOS resolves an unset ("natural") alignment from the app bundle's own
  // localization, which has no right-to-left language, so Arabic, Hebrew and
  // Persian text sat on the left of an RTL screen. React Native turns an
  // explicit "left" into the start side (right) in an RTL layout, so unaligned
  // text gets that, first, where any caller alignment still wins. Android
  // already starts text at the layout's start. Left to right: nothing added.
  const base =
    Platform.OS === "ios" && flat.textAlign === undefined && !(className && ALIGN_CLASS.test(className)) && layoutIsRtl()
      ? { fontFamily: family, textAlign: "left" as const }
      : { fontFamily: family };
  // Display tracking goes in this first entry, so a caller's own letterSpacing
  // (style or tracking-* class) still wins.
  const tracking =
    flat.letterSpacing === undefined && !(className && TRACKING_CLASS.test(className)) && !NO_DISPLAY_TRACKING.test(locale)
      ? displayTracking(fontSizeOf(flat.fontSize, className))
      : 0;
  const start = tracking ? { ...base, letterSpacing: tracking } : base;
  return (
    <RNText
      className={className}
      style={[start, style, ...(bold ? [{ fontFamily: family }] : []), ...(joined ? [{ letterSpacing: 0 }] : [])]}
      {...rest}
    />
  );
}
