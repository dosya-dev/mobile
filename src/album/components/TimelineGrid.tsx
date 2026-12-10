import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LibraryBrowser } from "@/library/LibraryBrowser";
import type { LibraryItem, LibraryKind, LibraryScope } from "@/library/api";
import type { ViewerArchiveMode } from "@/viewer/viewerStore";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { EmptyState, ErrorState, type EmptyStateAction } from "@/ui/EmptyState";

/**
 * Album's photo grid: the Library's month-grouped recycling grid (photos
 * 3-up), narrowed by `scope`. Tap opens the viewer; while `selecting`, a tap
 * toggles the photo instead.
 */
export function TimelineGrid(props: {
  wsId: string | null;
  scope: LibraryScope;
  /** Photos tab: `media` for All (photos and videos), `photos` for the other chips. */
  kind?: LibraryKind;
  selecting: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  empty?: ReactElement;
  viewerTitle?: string;
  /** Archive tab: the viewer offers Unarchive instead of Archive. */
  viewerArchiveMode?: ViewerArchiveMode;
  /** The merged loaded rows, whenever they change (Live Photo twins for remove). */
  onLoadedFiles?: (files: LibraryItem[]) => void;
}) {
  return (
    <LibraryBrowser
      workspaceId={props.wsId}
      kind={props.kind ?? "photos"}
      layout="grid"
      scope={props.scope}
      selectable={props.selecting}
      selected={props.selected}
      onToggleSelect={props.onToggle}
      empty={props.empty}
      viewerTitle={props.viewerTitle}
      viewerArchiveMode={props.viewerArchiveMode}
      onLoadedFiles={props.onLoadedFiles}
    />
  );
}

/** Selection held by a screen: a set of file ids plus the mode flag. */
export function useSelection() {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const start = useCallback(() => setSelecting(true), []);
  const stop = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);
  return { selecting, selected, ids: [...selected], toggle, start, stop };
}

export interface SelectionAction {
  id: string;
  label: string;
  icon: IconName;
  destructive?: boolean;
  onPress: () => void;
}

/**
 * The bar under a grid while selecting: how many are picked, and what can be
 * done with them. Actions stay disabled until something is picked.
 */
export function SelectionBar({ count, actions, onCancel }: { count: number; actions: SelectionAction[]; onCancel: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const insets = useSafeAreaInsets();
  return (
    <View testID="album-selection-bar" className="border-t border-border bg-card px-3 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
      <View className="flex-row items-center justify-between px-1 pb-1">
        <Text className="text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }} accessibilityLiveRegion="polite">
          {t("files.label.countSelected", { count })}
        </Text>
        <Pressable testID="album-selection-cancel" accessibilityRole="button" onPress={onCancel} hitSlop={10}>
          <Text className="text-[14px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.cancel")}</Text>
        </Pressable>
      </View>
      <View className="flex-row">
        {actions.map((a) => (
          <Pressable
            key={a.id}
            testID={`album-selection-${a.id}`}
            accessibilityRole="button"
            accessibilityLabel={a.label}
            accessibilityState={{ disabled: count === 0 }}
            disabled={count === 0}
            onPress={a.onPress}
            className={"min-h-[52px] flex-1 items-center justify-center gap-1 " + (count === 0 ? "opacity-40" : "")}
          >
            <Icon name={a.icon} size={22} color={a.destructive ? tokens.destructive : tokens.foreground} />
            <Text className={"text-[12px] " + (a.destructive ? "text-destructive" : "text-foreground")} style={{ fontFamily: fonts.medium }} numberOfLines={1}>
              {a.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/**
 * Album's empty and failed-load state: a thin wrapper over the shared
 * EmptyState (src/ui/EmptyState.tsx) with the photo cards. With `onRetry` it
 * is the failed-load variant (red badge, "Try again"); an
 * `alert-circle-outline` icon also draws the badge. `primary` is the next
 * step as a pill, `fill={false}` inside lists that cannot grow (FlashList).
 */
export function AlbumEmpty({ icon, title, description, testID, children, primary, secondary, onRetry, compact, fill, inset }: {
  icon: IconName;
  title: string;
  description?: string;
  testID?: string;
  children?: ReactNode;
  primary?: EmptyStateAction;
  secondary?: EmptyStateAction;
  /** A failed load: draws the error variant with Try again wired to this. */
  onRetry?: () => void;
  compact?: boolean;
  fill?: boolean;
  inset?: boolean;
}) {
  const errorIcon = icon === "alert-circle-outline";
  if (onRetry) {
    return (
      <ErrorState
        testID={testID}
        icon={errorIcon ? "images-outline" : icon}
        cards="photos"
        title={title}
        body={description}
        onRetry={onRetry}
        compact={compact}
        fill={fill}
        inset={inset}
      >
        {children}
      </ErrorState>
    );
  }
  return (
    <EmptyState
      testID={testID}
      icon={icon}
      cards="photos"
      error={errorIcon}
      title={title}
      body={description}
      primary={primary}
      secondary={secondary}
      compact={compact}
      fill={fill}
      inset={inset}
    >
      {children}
    </EmptyState>
  );
}
