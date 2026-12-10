import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Checkbox } from "@/ui/Checkbox";
import { Icon } from "@/ui/Icon";
import { toast } from "@/ui/toast";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { LibrarySong } from "../api";
import { useMusicLibrary } from "../hooks";
import { selectAllModel } from "../selectAll";
import { ListCover, artworkHint } from "./ListCover";
import { EmptyState, ErrorState } from "@/ui/EmptyState";

/** Songs not in the list, once each (the cursor is an offset, so a row can repeat on the next page). */
function addableOf(rows: LibrarySong[], existingIds: ReadonlySet<string>): string[] {
  const ids: string[] = [];
  const known = new Set<string>();
  for (const s of rows) if (!existingIds.has(s.file_id) && !known.has(s.file_id)) { known.add(s.file_id); ids.push(s.file_id); }
  return ids;
}

/**
 * Pick songs from the library (search is the server's `q`) with checkboxes.
 * The picks are kept in the order they were ticked, and that is the order
 * `onAdd` receives. Songs already in the list show as added and cannot be
 * ticked: a song is in a list at most once. "Select all" ticks every song of
 * the search that is not in the list, reading the pages not loaded yet, up to
 * the list's song limit.
 */
export function AddSongsSheet({
  visible, wsId, existingIds, busy = false, onClose, onAdd,
}: {
  visible: boolean;
  wsId: string;
  existingIds: ReadonlySet<string>;
  busy?: boolean;
  onClose: () => void;
  /** `songs` are the picked rows (same order) for callers that show them before saving. */
  onAdd: (fileIds: string[], songs: LibrarySong[]) => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const seen = useRef(new Map<string, LibrarySong>());
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);
  // The search whose "Select all" stopped at the list's song limit.
  const [cappedFor, setCappedFor] = useState<string | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    if (!visible) { setPicked([]); setQ(""); setDebounced(""); setCappedFor(null); }
  }, [visible]);

  const lib = useMusicLibrary(wsId, "songs", debounced ? { q: debounced, enabled: visible } : { enabled: visible });
  const songs = useMemo(() => lib.data?.pages.flatMap((p) => p.items as LibrarySong[]) ?? [], [lib.data]);

  for (const s of songs) seen.current.set(s.file_id, s);
  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const matchIds = useMemo(() => addableOf(songs, existingIds), [songs, existingIds]);
  const matchSet = useMemo(() => new Set(matchIds), [matchIds]);
  const pickedSet = useMemo(() => new Set(picked), [picked]);
  let pickedElsewhere = 0;
  for (const id of picked) if (!matchSet.has(id) && !existingIds.has(id)) pickedElsewhere++;
  const all = selectAllModel(matchIds, !lib.hasNextPage, (id) => pickedSet.has(id), pickedElsewhere, existingIds.size);
  const selectAllDisabled = bulkLoading || songs.length === 0 || (!lib.hasNextPage && matchIds.length === 0) || (all.state === "none" && all.room === 0);
  const showRoomNote = cappedFor === debounced && all.state !== "none";

  const onSelectAll = async () => {
    if (selectAllDisabled) return;
    if (all.state === "all") {
      setPicked((cur) => cur.filter((id) => !matchSet.has(id)));
      return;
    }
    const need = all.room - all.ticked;
    const searched = debounced;
    let ids = matchIds;
    let fresh = ids.filter((id) => !pickedSet.has(id)).length;
    let more = !!lib.hasNextPage;
    if (more && fresh <= need) {
      setBulkLoading(true);
      try {
        // The server caps the library at 10 000 rows: 20 pages of 500.
        for (let i = 0; i < 20 && more && fresh <= need; i++) {
          const r = await lib.fetchNextPage();
          if (r.isError) throw r.error ?? new Error("page failed");
          ids = addableOf(r.data?.pages.flatMap((p) => p.items as LibrarySong[]) ?? [], existingIds);
          fresh = ids.filter((id) => !pickedSet.has(id)).length;
          more = !!r.hasNextPage;
        }
      } catch {
        if (alive.current) { setBulkLoading(false); toast(t("common.error.somethingWentWrong"), "error"); }
        return;
      }
      if (!alive.current) return;
      setBulkLoading(false);
    }
    setCappedFor(fresh > need ? searched : null);
    setPicked((cur) => {
      const have = new Set(cur);
      return [...cur, ...ids.filter((id) => !have.has(id)).slice(0, Math.max(0, need))];
    });
  };

  const selectAllChecked = all.state === "all" ? true : all.state === "some" ? "mixed" as const : false;
  const selectAllRow = songs.length === 0 ? null : (
    <View>
      <Pressable
        testID="add-songs-select-all"
        accessibilityRole="checkbox"
        accessibilityLabel={t("common.action.selectAll")}
        accessibilityState={{ checked: selectAllChecked, disabled: selectAllDisabled, busy: bulkLoading }}
        disabled={selectAllDisabled}
        onPress={() => void onSelectAll()}
        className="min-h-[48px] flex-row items-center gap-3 border-b border-border px-4 py-1.5"
        style={{ opacity: selectAllDisabled && !bulkLoading ? 0.5 : 1 }}
      >
        <Text className="min-w-0 flex-1 text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{t("common.action.selectAll")}</Text>
        <View pointerEvents="none" className="h-[22px] w-[22px] items-center justify-center">
          {bulkLoading ? (
            <ActivityIndicator testID="add-songs-select-all-busy" size="small" color={tokens.mutedForeground} />
          ) : (
            <Icon
              name={all.state === "all" ? "checkbox" : all.state === "some" ? "checkbox-mixed" : "square-outline"}
              size={22}
              color={all.state === "none" ? tokens.mutedForeground : tokens.primary}
            />
          )}
        </View>
      </Pressable>
      {showRoomNote ? (
        <Text testID="add-songs-room-note" accessibilityLiveRegion="polite" className="px-4 pt-2 text-[13px] text-muted-foreground">
          {t("music.label.onlyCountMoreSongsFit", { count: all.room })}
        </Text>
      ) : null}
    </View>
  );

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-background" edges={["top", "bottom"]}>
        <View className="flex-row items-center gap-2 px-4 pt-2">
          <Text className="min-w-0 flex-1 text-[20px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{t("music.heading.addSongs")}</Text>
          <Pressable testID="add-songs-close" accessibilityRole="button" accessibilityLabel={t("common.close")} onPress={onClose} className="min-h-[44px] justify-center px-2">
            <Text style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.done")}</Text>
          </Pressable>
        </View>
        <View className="px-4 py-2">
          <TextInput
            testID="add-songs-search"
            value={q}
            onChangeText={setQ}
            placeholder={t("music.placeholder.searchYourSongs")}
            placeholderTextColor={tokens.mutedForeground}
            returnKeyType="search"
            className="h-10 rounded-lg bg-muted px-3 text-[15px] text-foreground"
          />
        </View>
        {lib.isLoading ? (
          <View className="flex-1 items-center justify-center"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>
        ) : (
          <FlatList
            data={songs}
            keyExtractor={(s) => s.file_id}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => {
              const title = item.title || item.name.replace(/\.[^.]+$/, "");
              const inList = existingIds.has(item.file_id);
              const checked = inList || picked.includes(item.file_id);
              return (
                <Pressable
                  testID={`add-song-${item.file_id}`}
                  accessibilityRole="checkbox"
                  accessibilityLabel={t("music.accessibility.selectSong", { title })}
                  accessibilityState={{ checked, disabled: inList }}
                  disabled={inList}
                  onPress={() => toggle(item.file_id)}
                  className="min-h-[56px] flex-row items-center gap-3 px-4 py-1.5"
                  style={{ opacity: inList ? 0.5 : 1 }}
                >
                  <ListCover fileIds={[item.file_id]} size={44} radius={8} hasArtwork={artworkHint(item)} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
                    <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>{inList ? t("music.label.alreadyAdded") : item.artist || item.album_artist || ""}</Text>
                  </View>
                  <View pointerEvents="none"><Checkbox checked={checked} onChange={() => undefined} /></View>
                </Pressable>
              );
            }}
            ListHeaderComponent={selectAllRow}
            ListEmptyComponent={lib.isError ? (
              <ErrorState compact testID="add-songs-error" icon="musical-notes" title={t("music.error.weCouldntLoadYourSongs")} onRetry={() => void lib.refetch()} />
            ) : (
              <EmptyState
                compact
                testID="add-songs-empty"
                icon="musical-notes"
                cards="rows"
                title={t("music.empty.noSongsFound")}
                body={q.trim() ? t("common.description.checkTheSpellingOrTryOtherWords") : undefined}
              />
            )}
            onEndReached={() => { if (lib.hasNextPage && !lib.isFetchingNextPage) void lib.fetchNextPage(); }}
            onEndReachedThreshold={0.6}
            contentContainerStyle={{ paddingBottom: 16, flexGrow: 1 }}
          />
        )}
        <View className="px-4 pb-2 pt-2">
          <Pressable
            testID="add-songs-confirm"
            accessibilityRole="button"
            accessibilityState={{ disabled: picked.length === 0 || busy || bulkLoading }}
            disabled={picked.length === 0 || busy || bulkLoading}
            onPress={() => onAdd(picked, picked.flatMap((id) => seen.current.get(id) ?? []))}
            className="min-h-[48px] items-center justify-center rounded-xl bg-primary"
            style={{ opacity: picked.length === 0 || busy || bulkLoading ? 0.5 : 1 }}
          >
            <Text style={{ color: tokens.primaryForeground, fontFamily: fonts.medium }}>{t("music.action.addCountSongs", { count: picked.length })}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}
