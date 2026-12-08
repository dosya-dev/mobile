// An album drawn as a Board: a mosaic of the photos at their own shapes in two
// columns, newest uploaded first, no date headings (a board is ideas, not a
// timeline). Items are dealt alternately (1st left, 2nd right, ...), so the
// reading order stays the viewer order and a new page never reshuffles what is
// already drawn. A tile is square until its picture reports its size.
// Mirrors the web board body (apps/web album detail, M5 in the canvas).
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import { useColorTheme } from "@/theme/useColorTheme";
import { fileKind } from "@/files/format";
import { fileOpenPath } from "@/files/file-open";
import { FileThumb } from "@/files/FileThumb";
import { SelectCheck } from "@/files/SelectCheck";
import { useViewerList } from "@/viewer/viewerStore";
import { VideoTile } from "@/library/LibraryBrowser";
import { useLibrary } from "@/library/hooks";
import { mergeLibraryPages } from "@/library/grouping";
import type { LibraryItem, LibrarySort } from "@/library/api";
import { LAYOUT_LABEL_KEY } from "@/album/layout";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import type { AlbumBodyProps } from "./types";

const GAP = 6;
/** Board = upload order: the items are asked newest uploaded first, whatever the album's own sort. */
const SORT: LibrarySort = "uploaded_desc";
const MIN_ASPECT = 0.4;
const MAX_ASPECT = 2.5;

const isVideo = (f: LibraryItem) => fileKind(f.mime_type, f.extension) === "video";

/** Items dealt alternately into the columns, in order. */
export function boardColumns<T>(items: readonly T[], columns = 2): T[][] {
  const cols: T[][] = Array.from({ length: columns }, () => []);
  items.forEach((it, i) => cols[i % columns].push(it));
  return cols;
}

interface TileCallbacks { selecting: boolean; selected: ReadonlySet<string>; onOpen: (f: LibraryItem) => void; onToggle: (id: string) => void; onBeginSelect?: (id: string) => void }

const BoardPhoto = memo(function BoardPhoto({ file, selecting, selected, onOpen, onToggle, onBeginSelect }: TileCallbacks & { file: LibraryItem }) {
  const [aspect, setAspect] = useState(1);
  const isSelected = selected.has(file.id);
  const onSize = useCallback((w: number, h: number) => setAspect(Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, w / h))), []);
  return (
    <Pressable
      testID={`photo-${file.id}`}
      accessibilityRole="button"
      accessibilityLabel={file.name}
      accessibilityState={selecting ? { selected: isSelected } : undefined}
      onPress={() => (selecting ? onToggle(file.id) : onOpen(file))}
      onLongPress={selecting || !onBeginSelect ? undefined : () => onBeginSelect(file.id)}
    >
      <View testID={`board-tile-${file.id}`} className="overflow-hidden rounded-xl bg-muted" style={{ aspectRatio: aspect }}>
        <FileThumb file={file} variant="photo" columns={2} aspectRatio={aspect} onImageSize={onSize} />
        {selecting ? <SelectCheck selected={isSelected} testID={`select-${file.id}`} overlay row={0} col={0} /> : null}
      </View>
    </Pressable>
  );
});

export function BoardBody({ wsId, albumId, album, selecting, selected, onToggle, onBeginSelect, onLoadedFiles, empty }: AlbumBodyProps) {
  const t = useT();
  const { tokens } = useColorTheme();
  const router = useRouter();
  const setViewerList = useViewerList((s) => s.setViewerList);
  const scope = useMemo(() => ({ albumId }), [albumId]);
  const q = useLibrary(wsId, "media", SORT, "", scope);
  const lib = useMemo(() => mergeLibraryPages(q.data?.pages ?? []), [q.data]);
  const files = lib.files;
  const onLoadedRef = useRef(onLoadedFiles);
  onLoadedRef.current = onLoadedFiles;
  useEffect(() => { if (q.data) onLoadedRef.current(files); }, [q.data, files]);

  const open = useCallback((f: LibraryItem) => {
    setViewerList(files, album.title);
    router.push(fileOpenPath(f) as never);
  }, [files, album.title, router, setViewerList]);

  const columns = useMemo(() => boardColumns(files), [files]);

  if (!wsId || q.isLoading) {
    return <View className="flex-1 items-center justify-center"><ActivityIndicator testID="board-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  }
  if (q.isError) {
    return (
      <AlbumEmpty testID="board-error" icon="alert-circle-outline" title={t("album.error.weCouldNotLoadThis")}>
        <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void q.refetch()} />
      </AlbumEmpty>
    );
  }
  if (files.length === 0) return empty;

  const cb = { selecting, selected, onOpen: open, onToggle, onBeginSelect };
  const summary = `${t("album.label.countItems", { count: lib.total || files.length })} · ${t("album.label.newestFirst")}`;

  return (
    <ScrollView
      testID="board-body"
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
      scrollEventThrottle={64}
      onScroll={(e) => {
        const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
        if (contentOffset.y + layoutMeasurement.height > contentSize.height - layoutMeasurement.height * 1.5 && q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
      }}
    >
      <View className="flex-row items-center pb-3" style={{ gap: 7 }}>
        <View testID="board-badge" className="h-[22px] flex-row items-center gap-1 rounded-full border border-border px-2">
          <Icon name="images-outline" size={11} color={tokens.foreground} />
          <Text className="text-[11.5px] text-foreground" style={{ fontFamily: fonts.bold }}>{t(LAYOUT_LABEL_KEY.board)}</Text>
        </View>
        <Text testID="board-summary" className="text-[13px] text-muted-foreground">{summary}</Text>
      </View>
      <View className="flex-row items-start" style={{ gap: GAP }}>
        {columns.map((col, i) => (
          <View key={i} testID={`board-col-${i}`} className="flex-1" style={{ gap: GAP }}>
            {col.map((f) => isVideo(f)
              ? <View key={f.id} className="overflow-hidden rounded-xl"><VideoTile file={f} selectable={selecting} selected={selected.has(f.id)} checks={selecting} row={0} col={0} onOpen={() => open(f)} onToggle={() => onToggle(f.id)} onMore={onBeginSelect ? () => onBeginSelect(f.id) : undefined} /></View>
              : <BoardPhoto key={f.id} file={f} {...cb} />)}
          </View>
        ))}
      </View>
      {q.isFetchingNextPage ? <ActivityIndicator className="py-4" accessibilityLabel={t("common.status.loading")} /> : null}
    </ScrollView>
  );
}
