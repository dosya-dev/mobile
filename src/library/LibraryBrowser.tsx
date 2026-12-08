import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from "react";
import { usePullRefresh } from "@/lib/usePullRefresh";
import { ActivityIndicator, Pressable, RefreshControl, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import Animated from "react-native-reanimated";
import { useRouter } from "expo-router";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { ErrorText } from "@/ui/ErrorText";
import { useColorTheme } from "@/theme/useColorTheme";
import { FileThumb } from "@/files/FileThumb";
import { FileRow } from "@/files/FileRow";
import { FileCard } from "@/files/FileCard";
import type { FileViewMode } from "@/files/viewPrefs";
import { fileKind, formatBytes, normalizeExt } from "@/files/format";
import { fileOpenPath } from "@/files/file-open";
import { isFullLock, isKnownLocked } from "@/files/lock";
import { useViewerList, type ViewerArchiveMode } from "@/viewer/viewerStore";
import { useLibrary } from "./hooks";
import { mergeLibraryPages, type Library } from "./grouping";
import { LIBRARY_PAGE_SIZE, KIND_KEYS, plural, type LibraryItem, type LibraryKind, type LibraryScope, type LibrarySort } from "./api";
import { useT } from "@/lib/i18n";
import { byteCount } from "@/lib/format-locale";
import { isLiveStill } from "@/files/livePhotos";
import { VideoPoster } from "@/files/VideoPoster";
import { SelectCheck } from "@/files/SelectCheck";
import { useSelectedScale } from "@/files/selection/useSelectedScale";
import { useKeyedCallbacks } from "@/files/selection/useKeyedCallbacks";
import { useSelectionMotion, visibleRowsOf } from "@/files/selection/SelectionMotion";

const PHOTO_COLUMNS = 3;
const VIDEO_COLUMNS = 2;
const DOC_COLUMNS = 3;
const GUTTER = 2;

const EMPTY_ICON: Record<LibraryKind, IconName> = {
  photos: "images-outline",
  media: "images-outline",
  videos: "videocam-outline",
  documents: "document-outline",
};

/**
 * What the list is made of. One flat run of cells instead of sections of rows:
 * a month header (full width), then its files one cell each, then blanks that
 * fill the month's last row so the next header starts on a fresh one.
 *
 * `row` is the file's row counted across every month, for the check circles'
 * entrance wave; `col` its column.
 */
export type LibraryCell =
  | { t: "header"; key: string; title: string; count: number; loaded: number }
  | { t: "file"; file: LibraryItem; row: number; col: number }
  | { t: "pad"; key: string };

/** Lay a library out as cells for a grid `columns` wide. Also returns where the headers sit, for sticking them. */
export function libraryCells(months: Library["months"], columns: number): { cells: LibraryCell[]; headers: number[] } {
  const cells: LibraryCell[] = [];
  const headers: number[] = [];
  let row = 0;
  for (const m of months) {
    headers.push(cells.length);
    cells.push({ t: "header", key: m.key, title: m.label, count: m.count, loaded: m.files.length });
    m.files.forEach((file, i) => cells.push({ t: "file", file, row: row + Math.floor(i / columns), col: i % columns }));
    const tail = m.files.length % columns;
    for (let i = tail === 0 ? columns : tail; i < columns; i++) cells.push({ t: "pad", key: `${m.key}:${i}` });
    row += Math.ceil(m.files.length / columns);
  }
  return { cells, headers };
}

const NO_SELECTION: ReadonlySet<string> = new Set();
const CELL_ROW = { flexDirection: "row" } as const;
/** A photo or video tile's cell: half a gutter all round (the list adds the other half at the edges). */
const TILE_CELL = { flexDirection: "row", padding: GUTTER / 2 } as const;
/** A plain style on the hottest tile in the app; see FileThumb. */
const PHOTO_CLIP = { overflow: "hidden" } as const;

export type TileProps = {
  file: LibraryItem;
  /** Selection mode: a tap toggles instead of opening, and a hold does nothing. */
  selectable: boolean;
  selected: boolean;
  /** Check circle mounted; stays true through the selection exit fade. */
  checks: boolean;
  row: number;
  col: number;
  onOpen: () => void;
  onToggle: () => void;
  onMore?: () => void;
};

/**
 * One photo in the 3-up grid. Memoised with stable callbacks from the browser,
 * so a tap in selection mode re-renders this tile only. Square at rest; a
 * selected tile shrinks and rounds (useSelectedScale).
 */
export const PhotoTile = memo(function PhotoTile({ file, selectable, selected, checks, row, col, onOpen, onToggle, onMore }: TileProps) {
  const scaleStyle = useSelectedScale(selected, 0, file.id);
  return (
    <Pressable
      testID={`photo-${file.id}`}
      accessibilityRole="button"
      accessibilityLabel={file.name}
      accessibilityState={selectable ? { selected } : undefined}
      onPress={selectable ? onToggle : onOpen}
      onLongPress={selectable ? undefined : onMore}
      style={{ flex: 1 }}
    >
      <Animated.View style={[PHOTO_CLIP, scaleStyle]}>
        <FileThumb file={file} variant="photo" live={isLiveStill(file)} />
        {isKnownLocked(file) ? (
          <View className="absolute end-1 top-1 rounded-full bg-black/50 p-1">
            <Icon name="lock-closed" size={12} color="#ffffff" />
          </View>
        ) : null}
        {checks ? <SelectCheck selected={selected} testID={`select-${file.id}`} overlay row={row} col={col} /> : null}
      </Animated.View>
    </Pressable>
  );
});

/**
 * One video in the 2-up grid: a 16:9 plate with its poster, play mark, format
 * pill and name. Memoised like PhotoTile. `square` draws it in a photo cell
 * (the mixed photos-and-videos grid), so rows stay even.
 */
export const VideoTile = memo(function VideoTile({ file, selectable, selected, checks, row, col, onOpen, onToggle, onMore, square }: TileProps & { square?: boolean }) {
  const scaleStyle = useSelectedScale(selected);
  // Only a full lock hides the play mark - a view-only video streams fine, so its card keeps the affordance.
  const locked = isFullLock(file);
  return (
    <Pressable
      testID={`video-${file.id}`}
      accessibilityRole="button"
      accessibilityLabel={file.name}
      accessibilityState={selectable ? { selected } : undefined}
      onPress={selectable ? onToggle : onOpen}
      onLongPress={selectable ? undefined : onMore}
      style={{ flex: 1, aspectRatio: square ? 1 : 16 / 9 }}
    >
      <Animated.View style={[{ flex: 1 }, scaleStyle]} className="relative overflow-hidden bg-muted">
        <VideoPoster file={file} />
        <View className="absolute inset-0 items-center justify-center">
          <View className="rounded-full bg-black/45 p-2">
            <Icon testID={`video-${locked ? "lock" : "play"}-${file.id}`} name={locked ? "lock-closed" : "play-circle"} size={36} color="#ffffff" />
          </View>
        </View>
        <View className="absolute end-1.5 top-1.5 rounded bg-black/50 px-1.5 py-0.5">
          <Text className="text-[10px] font-semibold uppercase text-white">{normalizeExt(file.extension).toUpperCase() || "VIDEO"}</Text>
        </View>
        <View className="absolute inset-x-0 bottom-0 bg-black/50 px-2 pb-1.5 pt-4">
          <Text className="text-xs font-medium text-white" numberOfLines={1}>{file.name}</Text>
          <Text className="text-[10px] text-white/80">{formatBytes(file.size_bytes)}</Text>
        </View>
        {checks ? <SelectCheck selected={selected} testID={`select-${file.id}`} overlay row={row} col={col} /> : null}
      </Animated.View>
    </Pressable>
  );
});

/** A cell's key: the file's id, or the month for a header and its blanks. */
export function libraryCellKey(cell: LibraryCell): string {
  return cell.t === "file" ? cell.file.id : cell.t === "header" ? `section:${cell.key}` : `pad:${cell.key}`;
}

/**
 * The Library view: every file of the given `kind` in the workspace, grouped
 * by month, newest first, with a full-width Load more button instead of
 * pages.
 *
 * The list is a recycling grid (FlashList), one cell per file. It used to be
 * a SectionList of rows, which built every tile from nothing as it scrolled
 * in and threw it away as it scrolled out: on a Galaxy A06 that kept the JS
 * thread about 95% busy during a scroll and four frames in ten arrived late
 * (measured 11-27). A recycling list keeps a pool of tiles and re-points them
 * at the next photos instead. Photo tiles are recycled as they are (PhotoTile
 * and FileThumb hold nothing that belongs to one file); the other tiles are
 * keyed by file, so they remount, which is what they did before.
 *
 * Tap opens the viewer with the whole loaded
 * library as its context; long-press hands the item to the caller's actions
 * sheet, which already knows how to move / share / delete a file.
 *
 * `kind` picks the query (useLibrary is keyed by it); `layout` picks the row
 * shape. `"list"` renders one `FileRow` per item for every kind. `"grid"`
 * renders each kind's own tile: photos 3-up `FileThumb variant="photo"`
 * tiles, videos 2-up 16:9 plate cards, and documents 3-up `FileCard` tiles
 * (the same square tile the All grid uses).
 *
 * Selection (owned by the caller, FileBrowser): while `selectable`, a tap
 * toggles the item through `onToggleSelect` instead of opening it, and every
 * tile shows a check circle (`checks` keeps them mounted through the exit
 * fade). `onLoadedFiles` hands the caller the merged loaded list so it can
 * carry Live Photo twins along on a move. The visible rows, counted across
 * months, go to the selection motion for the circles' entrance wave.
 *
 * Album passes a `scope` (archived only/excluded, a photo chip, or one
 * album's items), its own `empty` state and the viewer's `viewerTitle`.
 */
export function LibraryBrowser({ workspaceId, kind, sort = "taken_desc", layout, onMore, selectable = false, checks, selected = NO_SELECTION, onToggleSelect, onLoadedFiles, scope, empty, viewerTitle, viewerArchiveMode }: {
  workspaceId: string | null; kind: LibraryKind; sort?: LibrarySort; layout: FileViewMode; onMore?: (file: LibraryItem) => void;
  scope?: LibraryScope;
  /** Replaces the kind's empty state. */
  empty?: ReactElement;
  /** The viewer's context name; defaults to the kind's title. */
  viewerTitle?: string;
  /** What the viewer's Album archive action does for files opened here (Album's Archive tab: 'unarchive'). */
  viewerArchiveMode?: ViewerArchiveMode;
  selectable?: boolean;
  /** Check circles mounted (defaults to `selectable`). */
  checks?: boolean;
  selected?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  /** Called with the merged loaded list whenever it changes. */
  onLoadedFiles?: (files: LibraryItem[]) => void;
}) {
  const { tokens } = useColorTheme();
  const router = useRouter();
  const setViewerList = useViewerList((s) => s.setViewerList);
  const q = useLibrary(workspaceId, kind, sort, "", scope);
  // The spinner is for a pull only, not for the app's own refetches (usePullRefresh).
  const pull = usePullRefresh(() => q.refetch());
  const lib = useMemo(() => mergeLibraryPages(q.data?.pages ?? []), [q.data]);
  const t = useT();
  const keys = KIND_KEYS[kind];

  const isMediaVideo = (f: LibraryItem) => kind === "media" && fileKind(f.mime_type, f.extension) === "video";
  const columns = layout === "list" ? 1 : kind === "videos" ? VIDEO_COLUMNS : kind === "photos" || kind === "media" ? PHOTO_COLUMNS : DOC_COLUMNS;
  // Memoised: a render of this component (a fetch flag flipping, the parent
  // re-rendering) must not hand the list new data when nothing in it changed.
  const { cells, headers } = useMemo(() => libraryCells(lib.months, columns), [lib, columns]);

  const openFile = (f: LibraryItem) => {
    if (viewerArchiveMode) setViewerList(lib.files, viewerTitle ?? t(keys.title), viewerArchiveMode);
    else setViewerList(lib.files, viewerTitle ?? t(keys.title));
    router.push(fileOpenPath(f) as never);
  };

  const onLoadedRef = useRef(onLoadedFiles);
  onLoadedRef.current = onLoadedFiles;
  useEffect(() => { onLoadedRef.current?.(lib.files); }, [lib.files]);

  // The list keeps the onViewableItemsChanged it was mounted with, so the
  // callback is stable and reads the motion through a ref.
  const motion = useSelectionMotion();
  const reportRef = useRef(motion.reportVisibleRows);
  reportRef.current = motion.reportVisibleRows;
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: { item: LibraryCell }[] }) => {
    const rows = viewableItems
      .filter((v) => v.item && v.item.t === "file")
      .map((v) => ({ index: (v.item as Extract<LibraryCell, { t: "file" }>).row }));
    const { first, count } = visibleRowsOf(rows, 1);
    reportRef.current(first, count);
  }, []);

  // Tiles are memoised, so their callbacks keep their identity across renders.
  const cb = useKeyedCallbacks();
  const showChecks = checks ?? selectable;
  const extraData = useMemo(() => [selectable, showChecks, selected, layout, kind], [selectable, showChecks, selected, layout, kind]);
  const tileProps = (f: LibraryItem, row: number, col: number): TileProps => ({
    file: f, selectable, selected: selected.has(f.id), checks: showChecks, row, col,
    onOpen: cb(`open:${f.id}`, () => openFile(f)),
    onToggle: cb(`toggle:${f.id}`, () => onToggleSelect?.(f.id)),
    onMore: onMore ? cb(`more:${f.id}`, () => onMore(f)) : undefined,
  });

  // A null workspace means the active workspace has not resolved yet, and
  // useLibrary is disabled until it does - so the query never reports loading
  // and the empty state below claimed the library was empty about a library
  // nobody had asked for. It is a wait, so it renders as one.
  if (!workspaceId || q.isLoading) {
    return <View testID={`${kind}-loading`} className="flex-1 items-center justify-center"><ActivityIndicator /></View>;
  }
  if (q.isError) {
    return (
      <View className="flex-1 items-center justify-center px-6">
        <ErrorText className="text-destructive mb-3">{t(keys.loadError)}</ErrorText>
        <Pressable accessibilityRole="button" onPress={() => q.refetch()} className="rounded-lg bg-primary px-4 py-2">
          <Text className="text-primary-foreground">{t("common.retry")}</Text>
        </Pressable>
      </View>
    );
  }

  const remaining = Math.max(0, lib.total - lib.loaded);
  const pct = lib.total > 0 ? Math.max(2, Math.round((lib.loaded / lib.total) * 100)) : 100;

  return (
    <FlashList
      testID="library-list"
      data={cells}
      keyExtractor={libraryCellKey}
      numColumns={columns}
      // Tiles are only swapped with tiles: a header or a blank is never
      // re-pointed at a photo, nor one kind of tile at another.
      getItemType={(cell) => (cell.t === "file" ? `${layout}:${kind}${isMediaVideo(cell.file) ? ":video" : ""}` : cell.t)}
      overrideItemLayout={(l, cell) => { if (cell.t === "header") l.span = columns; }}
      stickyHeaderIndices={headers}
      // The next page loads by itself a screen and a half before the end, so
      // scrolling a library of thousands never stops at a button every 60
      // photos. The Load more button below stays: it is the visible state
      // while a page is on its way, and the way on if a fetch fails.
      onEndReachedThreshold={1.5}
      onEndReached={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
      contentContainerStyle={{
        paddingBottom: 24,
        // The grids' edge inset: half a gutter here plus half around each tile
        // makes a full gutter at the edges and between tiles. Documents match
        // the All grid's inset (FileBrowser.tsx).
        paddingHorizontal: layout === "list" ? 0 : kind === "documents" ? 8 : GUTTER / 2,
      }}
      extraData={extraData}
      onViewableItemsChanged={onViewableItemsChanged}
      renderItem={({ item: cell }) => {
        if (cell.t === "pad") return null;
        if (cell.t === "header") {
          return (
            <View className="flex-row items-baseline gap-2 bg-background px-4 pb-1.5 pt-3">
              <Text className="text-sm font-semibold text-foreground">{cell.title}</Text>
              <Text className="text-xs text-muted-foreground">{plural(kind, cell.count, t)}</Text>
              {cell.loaded < cell.count ? <Text className="text-xs text-muted-foreground">{t("files.label.filecountLoaded", { fileCount: byteCount(cell.loaded) })}</Text> : null}
            </View>
          );
        }
        const p = tileProps(cell.file, cell.row, cell.col);
        if (layout === "list") {
          return (
            <FileRow
              key={p.file.id}
              file={p.file} onPress={p.onOpen} onMore={p.onMore}
              selectable={selectable} checks={showChecks} selected={p.selected} onToggleSelect={p.onToggle} row={cell.row}
            />
          );
        }
        // Each tile sits in a one-item row, so `flex: 1` on the tile means
        // "fill the column", as it did when a row held the whole line.
        if (kind === "documents") {
          return (
            <View style={CELL_ROW}>
              <FileCard
                key={p.file.id} file={p.file} onPress={p.onOpen} onMore={p.onMore}
                selectable={selectable} checks={showChecks} selected={p.selected} onToggleSelect={p.onToggle} row={cell.row} col={cell.col}
              />
            </View>
          );
        }
        if (kind === "videos") return <View style={TILE_CELL}><VideoTile key={p.file.id} {...p} /></View>;
        // The mixed grid draws a video as a video, square so the rows stay even.
        if (isMediaVideo(p.file)) return <View style={TILE_CELL}><VideoTile key={p.file.id} {...p} square /></View>;
        // No key: this is the tile the pool re-points at the next photo.
        return <View style={TILE_CELL}><PhotoTile {...p} /></View>;
      }}
      ListEmptyComponent={empty ??
        <View testID={`${kind}-empty`} className="items-center justify-center px-8 pt-32">
          <Icon name={EMPTY_ICON[kind]} size={40} color={tokens.mutedForeground} />
          <Text className="mt-3 text-sm font-semibold text-foreground">{t(keys.emptyTitle)}</Text>
          <Text className="mt-1 text-center text-xs text-muted-foreground">{t(keys.emptyDescription)}</Text>
        </View>
      }
      ListFooterComponent={
        lib.loaded === 0 ? null : lib.hasMore ? (
          <View className="items-center px-4 pt-4">
            <Text className="text-xs text-muted-foreground">{t(keys.showing, { loaded: byteCount(lib.loaded), total: byteCount(lib.total) })}</Text>
            <View className="my-2 h-0.5 w-40 overflow-hidden rounded-full bg-muted">
              <View className="h-full bg-primary" style={{ width: `${pct}%` }} />
            </View>
            <Pressable
              testID="load-more"
              accessibilityRole="button"
              disabled={q.isFetchingNextPage}
              onPress={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
              className="w-full items-center rounded-xl border border-border py-2.5"
            >
              {q.isFetchingNextPage ? <ActivityIndicator /> : <Text className="text-sm text-foreground">{t("files.label.loadMinMore", { min: byteCount(Math.min(LIBRARY_PAGE_SIZE, remaining)) })}</Text>}
            </Pressable>
          </View>
        ) : (
          <View className="items-center pt-4"><Text className="text-xs text-muted-foreground">{t(keys.allLoaded, { count: lib.total })}</Text></View>
        )
      }
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
    />
  );
}
