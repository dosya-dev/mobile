// An album drawn as a Story: a cover (the album's cover, else its first photo)
// with the Story badge, title and "month · N photos" over a dark fade, then one
// section per day: a small date heading, the day's caption, one large photo and
// the rest two per row. Days are UTC days (storyDayKey), the same key the API
// files captions under, so a caption never moves between days with the device's
// zone. Owners and editors write the caption in place. Mirrors the web
// StoryBody (apps/web/src/components/album/layouts/story-body.tsx).
//
// The cover runs to the top of the screen under a transparent native header
// (back, change kind, share drawn in white over a top scrim), as in the canvas;
// the screen's description / privacy / actions row follows the cover.
import { type ReactNode, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, ActivityIndicator, Pressable, TextInput, View, useWindowDimensions } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { HeaderHeightContext } from "@react-navigation/elements";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useKeyboardLift } from "@/ui/useKeyboardLift";
import { useT } from "@/lib/i18n";
import { formatDateWith } from "@/lib/format-locale";
import { inputStartAlign } from "@/lib/direction";
import { fileKind } from "@/files/format";
import { fileOpenPath } from "@/files/file-open";
import { FileThumb } from "@/files/FileThumb";
import type { FileItem } from "@/files/types";
import { useViewerList } from "@/viewer/viewerStore";
import { PhotoTile, VideoTile, type TileProps } from "@/library/LibraryBrowser";
import { useLibrary } from "@/library/hooks";
import { mergeLibraryPages } from "@/library/grouping";
import type { LibraryItem, LibrarySort } from "@/library/api";
import { useAlbumCaptions, useSetAlbumCaption } from "@/album/hooks";
import { LAYOUT_LABEL_KEY, storyDayKey } from "@/album/layout";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import type { AlbumBodyProps } from "./types";

export const CAPTION_MAX = 280;
const COVER_HEIGHT = 400;
const GAP = 8;
/** The native header's height below the status bar: the cover's bottom this close to it means the header sits on content (and the fallback when no navigator reports one). */
const HEADER_HEIGHT = 56;
const SORTS: readonly LibrarySort[] = ["taken_desc", "taken_asc", "uploaded_desc"];
const NOOP = () => {};

interface StoryDay { key: string; takenAt: number; files: LibraryItem[] }

/** The loaded files as days, in the order they come (a day appears once, where its first file is). */
export function storyDays(files: readonly LibraryItem[]): StoryDay[] {
  const byDay = new Map<string, StoryDay>();
  for (const f of files) {
    const key = storyDayKey(f.taken_at);
    const d = byDay.get(key);
    if (d) d.files.push(f);
    else byDay.set(key, { key, takenAt: f.taken_at, files: [f] });
  }
  return [...byDay.values()];
}

const isVideo = (f: LibraryItem) => fileKind(f.mime_type, f.extension) === "video";

const utcMonth = (s: number) => formatDateWith(s, { month: "long", year: "numeric", timeZone: "UTC" });

interface DayCaptionProps { wsId: string; albumId: string; day: string; caption: string | undefined; canEdit: boolean; onEditing?: () => void }

/** The day's caption: read-only for a viewer, a tap-to-edit line for an owner or editor. */
const DayCaptionEditor = memo(function DayCaptionEditor({ wsId, albumId, day, caption, canEdit, onEditing }: DayCaptionProps) {
  const t = useT();
  const { tokens } = useColorTheme();
  const set = useSetAlbumCaption(wsId, albumId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // One save per edit: Return saves, and the blur that follows must not save again.
  // (onSubmitEditing only fires once the IME has committed its composition, so a
  // candidate-confirming Return never saves half a word.)
  const settled = useRef(true);

  const open = () => { settled.current = false; setDraft(caption ?? ""); setEditing(true); };
  const finish = () => {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    const next = draft.trim().slice(0, CAPTION_MAX);
    if (next === (caption ?? "")) return;
    set.mutate({ day, caption: next }, { onError: () => toast(t("common.error.somethingWentWrong"), "error") });
  };

  const textStyle = { fontFamily: fonts.bold, fontSize: 20, lineHeight: 26 } as const;
  if (editing) {
    return (
      <TextInput
        testID={`story-caption-input-${day}`}
        accessibilityLabel={t("album.label.addACaption")}
        autoFocus
        onFocus={onEditing}
        value={draft}
        onChangeText={setDraft}
        maxLength={CAPTION_MAX}
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        onSubmitEditing={finish}
        onBlur={finish}
        placeholder={t("album.label.addACaption")}
        placeholderTextColor={tokens.mutedForeground}
        style={[textStyle, { color: tokens.foreground, paddingVertical: 2 }, inputStartAlign()]}
      />
    );
  }
  if (!canEdit) {
    return caption ? <Text className="text-foreground" style={textStyle}>{caption}</Text> : null;
  }
  return (
    <Pressable testID={`story-caption-${day}`} accessibilityRole="button" onPress={open} hitSlop={6}>
      <Text style={[textStyle, caption ? undefined : { color: tokens.mutedForeground }]} className={caption ? "text-foreground" : ""}>
        {caption || t("album.label.addACaption")}
      </Text>
    </Pressable>
  );
});

/**
 * Keyed by its day: a recycled list cell handed another day starts with a fresh
 * editor, so an open draft never saves to the wrong day.
 */
export function DayCaption(props: DayCaptionProps) {
  return <DayCaptionEditor key={props.day} {...props} />;
}

/** The cover: full width, 400pt below the status bar (the inset is part of it), the image filling it with the title block over a dark fade. */
function Cover({ file, title, summary }: { file: FileItem | null; title: string; summary: string }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const { width } = useWindowDimensions();
  const top = useSafeAreaInsets().top;
  const height = COVER_HEIGHT + top;
  const side = Math.max(width, height);
  return (
    <View testID="story-cover" className="overflow-hidden bg-muted" style={{ height }}>
      {file ? (
        <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ position: "absolute", top: 0, start: 0, width: side, height: side }}>
          <FileThumb file={file} variant="grid" />
        </View>
      ) : (
        <View className="absolute inset-0 items-center justify-center"><Icon name="images-outline" size={40} color={tokens.mutedForeground} /></View>
      )}
      {/* The fade: stacked scrims in place of a gradient (no gradient module in the app). */}
      <View pointerEvents="none" className="absolute inset-x-0 bottom-0" style={{ height: 220 }}>
        {[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.78].map((a, i) => (
          <View key={a} style={{ position: "absolute", start: 0, end: 0, bottom: 0, height: 220 - i * 26, backgroundColor: `rgba(0,0,0,${a / 2.2})` }} />
        ))}
      </View>
      {/* The top scrim keeps the white back button and icons readable over a light photo. */}
      <View testID="story-top-scrim" pointerEvents="none" className="absolute inset-x-0 top-0" style={{ height: top + 72 }}>
        {[0.5, 0.35, 0.2, 0.1].map((a, i) => (
          <View key={a} style={{ position: "absolute", start: 0, end: 0, top: 0, height: top + 72 - i * 16, backgroundColor: `rgba(0,0,0,${a / 2})` }} />
        ))}
      </View>
      <View className="absolute inset-x-4 bottom-5 gap-1.5">
        <View testID="story-badge" className="h-[22px] flex-row items-center gap-1 self-start rounded-full bg-black/50 px-2">
          <Icon name="book-outline" size={11} color="#ffffff" />
          <Text className="text-[11.5px] text-white" style={{ fontFamily: fonts.bold }}>{t(LAYOUT_LABEL_KEY.story)}</Text>
        </View>
        <Text accessibilityRole="header" className="text-white" style={{ fontFamily: fonts.bold, fontSize: 34, lineHeight: 36 }} numberOfLines={3}>{title}</Text>
        <Text testID="story-summary" className="text-[14px] text-white/85">{summary}</Text>
      </View>
    </View>
  );
}

export function StoryBody({ wsId, albumId, album, canEdit, selecting, selected, onToggle, onLoadedFiles, header, onCover, onPastCover, empty }: AlbumBodyProps) {
  const t = useT();
  const router = useRouter();
  const setViewerList = useViewerList((s) => s.setViewerList);
  const sort: LibrarySort = SORTS.includes(album.sort_mode as LibrarySort) ? (album.sort_mode as LibrarySort) : "taken_desc";
  const scope = useMemo(() => ({ albumId }), [albumId]);
  const q = useLibrary(wsId, "media", sort, "", scope);
  const lib = useMemo(() => mergeLibraryPages(q.data?.pages ?? []), [q.data]);
  const captions = useAlbumCaptions(wsId, albumId);
  const captionOf = useMemo(() => new Map((captions.data ?? []).map((c) => [c.day, c.caption])), [captions.data]);

  // The caption is edited in place, so the list must clear the keyboard and keep
  // the edited day in view (the screen does not resize for it, edge to edge on Android).
  const lift = useKeyboardLift();
  const listRef = useRef<FlashListRef<StoryDay>>(null);
  const editingIndex = useRef(-1);
  const scrollToEditing = useCallback(() => {
    if (editingIndex.current >= 0) listRef.current?.scrollToIndex({ index: editingIndex.current, viewPosition: 0.2, animated: true });
  }, []);
  useEffect(() => { if (lift > 0) scrollToEditing(); }, [lift, scrollToEditing]);

  const days = useMemo(() => storyDays(lib.files), [lib.files]);
  // What the viewer pages through and remove walks: the days as drawn.
  const files = useMemo(() => days.flatMap((d) => d.files), [days]);
  // One source for "is there a cover" and "is it empty": the days as drawn.
  const hasCover = !!wsId && !q.isLoading && !q.isError && files.length > 0;
  // The header floats over a Story the whole time; without a cover the content starts below it.
  const top = useSafeAreaInsets().top;
  const headerHeight = useContext(HeaderHeightContext) ?? top + HEADER_HEIGHT;
  const underHeader = (children: ReactNode) => <View testID="story-under-header" style={{ flex: 1, paddingTop: headerHeight }}>{children}</View>;
  const onCoverRef = useRef(onCover);
  onCoverRef.current = onCover;
  const onPastRef = useRef(onPastCover);
  onPastRef.current = onPastCover;
  // Past the cover the header turns solid; the screen hears of it only when that flips.
  const past = useRef(false);
  useEffect(() => {
    onCoverRef.current?.(hasCover);
    // The list is gone (error, loading): a retry remounts it at the top, under a transparent header.
    if (!hasCover && past.current) { past.current = false; onPastRef.current?.(false); }
  }, [hasCover]);
  // Leaving (a Change kind round-trip) never leaves the screen believing a cover is up.
  useEffect(() => () => { onCoverRef.current?.(false); onPastRef.current?.(false); }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = e.nativeEvent.contentOffset.y >= COVER_HEIGHT - HEADER_HEIGHT;
    if (next === past.current) return;
    past.current = next;
    onPastRef.current?.(next);
  }, []);

  const onLoadedRef = useRef(onLoadedFiles);
  onLoadedRef.current = onLoadedFiles;
  useEffect(() => { if (q.data) onLoadedRef.current(files); }, [q.data, files]);

  const open = useCallback((f: LibraryItem) => {
    setViewerList(files, album.title);
    router.push(fileOpenPath(f) as never);
  }, [files, album.title, router, setViewerList]);

  const tile = (f: LibraryItem): TileProps => ({
    file: f, selectable: selecting, selected: selected.has(f.id), checks: selecting, row: 0, col: 0, onOpen: () => open(f), onToggle: () => onToggle(f.id),
  });
  const renderTile = (f: LibraryItem) => {
    const p = tile(f);
    return isVideo(f) ? <VideoTile key={f.id} {...p} /> : <PhotoTile key={f.id} {...p} />;
  };

  if (!wsId || q.isLoading) {
    return underHeader(<>{header}<View className="flex-1 items-center justify-center"><ActivityIndicator testID="story-loading" accessibilityLabel={t("common.status.loading")} /></View></>);
  }
  if (q.isError) {
    return underHeader(
      <>
        {header}
        <AlbumEmpty testID="story-error" icon="alert-circle-outline" title={t("album.error.weCouldNotLoadThis")}>
          <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void q.refetch()} />
        </AlbumEmpty>
      </>,
    );
  }
  if (!hasCover) return underHeader(<>{header}{empty}</>);

  // Cover: the album's own, else the first photo (a video poster is not a cover).
  const coverFile: FileItem | null = album.cover_file_id
    ? (files.find((f) => f.id === album.cover_file_id) ?? ({ id: album.cover_file_id, name: "cover.jpg", size_bytes: 0, mime_type: "image/jpeg", extension: "jpg", created_at: 0, updated_at: 0, current_version: 0, lock_mode: "none", share_count: 0, comment_count: 0 } as FileItem))
    : (files.find((f) => !isVideo(f)) ?? null);
  // A reduce, not Math.min(...spread): an album can hold thousands of files (argument limits on Hermes).
  let first = files[0].taken_at;
  let last = first;
  for (const f of files) { if (f.taken_at < first) first = f.taken_at; if (f.taken_at > last) last = f.taken_at; }
  const from = utcMonth(first);
  const to = utcMonth(last);
  const range = from === to ? from : `${from} – ${to}`;
  const summary = `${range} · ${t("album.label.countItems", { count: lib.total || files.length })}`;

  return (
    <FlashList
      ref={listRef}
      testID="story-body"
      data={days}
      keyExtractor={(d: StoryDay) => d.key}
      extraData={[selected, selecting, captionOf, canEdit]}
      keyboardShouldPersistTaps="handled"
      onScroll={onScroll}
      scrollEventThrottle={32}
      onEndReachedThreshold={1.5}
      onEndReached={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
      contentContainerStyle={{ paddingBottom: 32 + lift }}
      ListHeaderComponent={<><Cover file={coverFile} title={album.title} summary={summary} />{header}</>}
      ListFooterComponent={q.isFetchingNextPage ? <ActivityIndicator className="py-4" accessibilityLabel={t("common.status.loading")} /> : null}
      renderItem={({ item: d, index }: { item: StoryDay; index: number }) => {
        const [large, ...rest] = d.files;
        const pairs: LibraryItem[][] = [];
        for (let i = 0; i < rest.length; i += 2) pairs.push(rest.slice(i, i + 2));
        return (
          <View testID={`story-day-${d.key}`} className="px-4 pt-7">
            <View className="gap-1.5">
              <Text accessibilityRole="header" className="text-[12.5px] text-muted-foreground" style={{ fontFamily: fonts.bold }}>
                {formatDateWith(d.takenAt, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}
              </Text>
              <DayCaption wsId={wsId} albumId={albumId} day={d.key} caption={captionOf.get(d.key)} canEdit={canEdit} onEditing={() => { editingIndex.current = index; scrollToEditing(); }} />
            </View>
            <View testID="story-large" className="pt-3">
              <View className="overflow-hidden rounded-[14px]" style={{ aspectRatio: 3 / 2, justifyContent: "center" }}>{renderTile(large)}</View>
            </View>
            {pairs.map((pair) => (
              <View key={pair[0].id} testID="story-row" className="flex-row pt-2" style={{ gap: GAP }}>
                {pair.map((f) => <View key={f.id} className="flex-1 overflow-hidden rounded-xl" style={{ aspectRatio: 1 }}>{renderTile(f)}</View>)}
                {pair.length === 1 ? <View className="flex-1" /> : null}
              </View>
            ))}
          </View>
        );
      }}
    />
  );
}
