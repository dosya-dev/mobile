import type { ReactNode } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import { Text } from "@/ui/Text";
import type { IconName } from "@/ui/Icon";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import { EmptyStateArt, EmptyStateMiniArt, type EmptyStateCards } from "./EmptyStateArt";

/**
 * Empty and failed-load states in the Vault style.
 *
 * One look for every "nothing here" and "we couldn't load this" in the app,
 * built from the same parts as the Vault, Album and Music intros so an empty
 * screen feels like a welcome rather than a dead end:
 *
 *   1. a picture panel (two tilted cards leaning on the primary tile with an
 *      icon; see EmptyStateArt),
 *   2. a LEFT-aligned (start-aligned) large heading and one line of help,
 *   3. the next step as a pill button at the bottom, with an optional quieter
 *      text button under it.
 *
 * A failed load uses the same picture with a red "!" badge (`error`) and a
 * "Try again" that refetches. It must never show the empty copy: branch on
 * `isError` BEFORE the empty branch. `ErrorState` below is that branch with
 * the common copy filled in.
 *
 * Three shapes:
 *   - `EmptyState` (default): a whole screen or a list with nothing else in it.
 *     The panel shrinks on short screens (window height under 700).
 *     `fill` (default true) grows to the available height and pins the buttons
 *     to the bottom; inside a FlatList give the list
 *     `contentContainerStyle={{ flexGrow: 1 }}` so it has room to grow.
 *   - `EmptyState compact`: pickers, sheets and lists that keep a header above
 *     the empty part. Smaller panel, tile and heading; buttons follow the text.
 *   - `InlineEmptyState`: a card for a section inside a screen (Memories on
 *     Album > Photos, Shared with me in Vault): a mini picture on the start
 *     side, title and line on the end side, an optional text action.
 *
 * Copy: short and plain, team voice ("we"), never a promise the code cannot
 * keep. Every string comes from the catalog through useT().
 *
 * testIDs: with `testID="x"` the parts are `x` (root), `x-title`, `x-body`,
 * `x-primary`, `x-secondary` (and `x-action` on the inline card), so callers
 * can keep the ids their tests already use.
 */

export type EmptyStateAction = {
  label: string;
  onPress: () => void;
  /** Defaults to `<testID>-primary` / `<testID>-secondary`. */
  testID?: string;
  /** Screen-reader label when it should say more than the visible label. */
  accessibilityLabel?: string;
};

/** Under this window height (an iPhone SE or a short Android) the picture shrinks. */
export const SHORT_SCREEN_HEIGHT = 700;

/** The panel height for a window: full or compact, short screen or not. */
export function emptyArtHeight(windowHeight: number, compact = false): number {
  const short = windowHeight < SHORT_SCREEN_HEIGHT;
  if (compact) return short ? 130 : 170;
  return short ? 190 : 260;
}

export type EmptyStateProps = {
  /** The icon on the tile. */
  icon: IconName;
  /** What the two tilted cards hint at. Default "files". */
  cards?: EmptyStateCards;
  title: string;
  body?: string;
  primary?: EmptyStateAction;
  secondary?: EmptyStateAction;
  /** A failed load: red badge on the tile. Use ErrorState for the common copy. */
  error?: boolean;
  /** Smaller panel, tile and heading for pickers, sheets and lists with a header. */
  compact?: boolean;
  /** Grow to the available height and pin the buttons to the bottom. Default: true unless compact. */
  fill?: boolean;
  /** Overrides the panel height (otherwise emptyArtHeight of the window). */
  artHeight?: number;
  /** Horizontal padding of 20; turn off inside a screen that already pads. Default true. */
  inset?: boolean;
  /** Extra content under the text, e.g. the current-device row on Sessions. */
  children?: ReactNode;
  testID?: string;
};

/** The full-width pill: the next step, in thumb reach. */
function Pill({ action, testID }: { action: EmptyStateAction; testID?: string }) {
  return (
    <Pressable
      testID={action.testID ?? testID}
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      onPress={action.onPress}
      className="h-[54px] flex-row items-center justify-center rounded-full bg-primary px-6 active:opacity-85"
    >
      <Text className="text-base text-primary-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>
        {action.label}
      </Text>
    </Pressable>
  );
}

/** The quiet second choice under the pill. */
function Quiet({ action, testID }: { action: EmptyStateAction; testID?: string }) {
  return (
    <Pressable
      testID={action.testID ?? testID}
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      onPress={action.onPress}
      className="min-h-[44px] items-center justify-center px-4"
    >
      <Text className="text-base text-muted-foreground" style={{ fontFamily: fonts.medium }}>{action.label}</Text>
    </Pressable>
  );
}

const part = (testID: string | undefined, name: string) => (testID ? `${testID}-${name}` : undefined);

export function EmptyState(props: EmptyStateProps) {
  const windowHeight = useWindowDimensions().height;
  const compact = props.compact === true;
  const fill = props.fill ?? !compact;
  const artHeight = props.artHeight ?? emptyArtHeight(windowHeight, compact);
  const hasActions = !!props.primary || !!props.secondary;

  return (
    <View
      testID={props.testID}
      className={(fill ? "flex-1 " : "") + (props.inset === false ? "" : "px-5 ") + (compact ? "pt-3 pb-3" : "pt-4 pb-4")}
    >
      <EmptyStateArt icon={props.icon} cards={props.cards} height={artHeight} error={props.error} />
      <View className={compact ? "mt-4 gap-1.5" : "mt-6 gap-2.5"}>
        <Text
          testID={part(props.testID, "title")}
          accessibilityRole="header"
          className={(compact ? "text-2xl" : "text-3xl") + " leading-tight text-foreground"}
          style={{ fontFamily: fonts.bold }}
        >
          {props.title}
        </Text>
        {props.body ? (
          <Text testID={part(props.testID, "body")} className="text-base leading-6 text-muted-foreground">
            {props.body}
          </Text>
        ) : null}
      </View>
      {props.children ? <View className="mt-5">{props.children}</View> : null}
      {fill ? <View className="min-h-6 flex-1" /> : null}
      {hasActions ? (
        <View className={(fill ? "" : "mt-6 ") + "gap-1.5"}>
          {props.primary ? <Pill action={props.primary} testID={part(props.testID, "primary")} /> : null}
          {props.secondary ? <Quiet action={props.secondary} testID={part(props.testID, "secondary")} /> : null}
        </View>
      ) : null}
    </View>
  );
}

export type ErrorStateProps = Omit<EmptyStateProps, "title" | "error" | "primary" | "icon"> & {
  /** Defaults to "We couldn't load this". */
  title?: string;
  /** Defaults to "Nothing is lost. Check your connection and try again." */
  body?: string;
  /** Usually the query's refetch. Drawn as the "Try again" pill. */
  onRetry: () => void;
  /** Defaults to a cloud with a line through it. */
  icon?: IconName;
};

/**
 * A failed load: the empty-state picture with the red badge, a reassuring
 * line and Try again. Use it for the `isError` branch of a query, before the
 * empty branch, so a failure never reads as "nothing here".
 */
export function ErrorState({ title, body, onRetry, icon, testID, ...rest }: ErrorStateProps) {
  const t = useT();
  return (
    <EmptyState
      {...rest}
      testID={testID ?? "error-state"}
      error
      icon={icon ?? "cloud-offline-outline"}
      title={title ?? t("common.error.weCouldntLoadThis")}
      body={body ?? t("common.description.nothingIsLostCheckYourConnectionAndTryAgain")}
      primary={{ label: t("common.action.tryAgain"), onPress: onRetry, testID: `${testID ?? "error-state"}-retry` }}
    />
  );
}

export type InlineEmptyStateProps = {
  icon: IconName;
  /** "photos" (default) draws two small photos, "files" two small file cards. */
  cards?: EmptyStateCards;
  title: string;
  body?: string;
  /** A text action under the line, e.g. "Turn on" or "Try again". */
  action?: EmptyStateAction;
  error?: boolean;
  testID?: string;
};

/**
 * A section's empty, off or failed state as a compact card: mini picture on
 * the start side, title and one line on the end side. The card's own margins
 * are the caller's (it is usually placed inside padded content).
 */
export function InlineEmptyState(props: InlineEmptyStateProps) {
  return (
    <View testID={props.testID} className="flex-row items-center gap-3.5 rounded-3xl border border-border bg-card p-2.5">
      <EmptyStateMiniArt icon={props.icon} cards={props.cards} error={props.error} />
      <View className="min-w-0 flex-1 gap-1 pe-1.5">
        <Text
          testID={part(props.testID, "title")}
          accessibilityRole="header"
          className="text-[18px] leading-tight text-foreground"
          style={{ fontFamily: fonts.bold }}
        >
          {props.title}
        </Text>
        {props.body ? (
          <Text testID={part(props.testID, "body")} className="text-sm leading-5 text-muted-foreground">
            {props.body}
          </Text>
        ) : null}
        {props.action ? (
          <Pressable
            testID={props.action.testID ?? part(props.testID, "action")}
            accessibilityRole="button"
            accessibilityLabel={props.action.accessibilityLabel ?? props.action.label}
            onPress={props.action.onPress}
            hitSlop={{ top: 6, bottom: 6 }}
            className="min-h-[44px] justify-center self-start"
          >
            <Text className="text-[15px] text-foreground underline" style={{ fontFamily: fonts.medium }}>{props.action.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
