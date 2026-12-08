import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Checkbox } from "@/ui/Checkbox";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { LibrarySong } from "../api";
import { useMusicLibrary } from "../hooks";
import { ListCover } from "./ListCover";
import { MusicEmpty } from "./MusicEmpty";

/**
 * Pick songs from the library (search is the server's `q`) with checkboxes.
 * The picks are kept in the order they were ticked, and that is the order
 * `onAdd` receives. Songs already in the list show as added and cannot be
 * ticked: a song is in a list at most once.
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
  useEffect(() => {
    if (!visible) { setPicked([]); setQ(""); setDebounced(""); }
  }, [visible]);

  const lib = useMusicLibrary(wsId, "songs", debounced ? { q: debounced, enabled: visible } : { enabled: visible });
  const songs = useMemo(() => lib.data?.pages.flatMap((p) => p.items as LibrarySong[]) ?? [], [lib.data]);

  for (const s of songs) seen.current.set(s.file_id, s);
  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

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
                  <ListCover fileIds={[item.file_id]} size={44} radius={8} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
                    <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>{inList ? t("music.label.alreadyAdded") : item.artist || item.album_artist || ""}</Text>
                  </View>
                  <View pointerEvents="none"><Checkbox checked={checked} onChange={() => undefined} /></View>
                </Pressable>
              );
            }}
            ListEmptyComponent={<MusicEmpty title={t("music.empty.noSongsFound")} />}
            onEndReached={() => { if (lib.hasNextPage && !lib.isFetchingNextPage) void lib.fetchNextPage(); }}
            onEndReachedThreshold={0.6}
            contentContainerStyle={{ paddingBottom: 16, flexGrow: 1 }}
          />
        )}
        <View className="px-4 pb-2 pt-2">
          <Pressable
            testID="add-songs-confirm"
            accessibilityRole="button"
            accessibilityState={{ disabled: picked.length === 0 || busy }}
            disabled={picked.length === 0 || busy}
            onPress={() => onAdd(picked, picked.flatMap((id) => seen.current.get(id) ?? []))}
            className="min-h-[48px] items-center justify-center rounded-xl bg-primary"
            style={{ opacity: picked.length === 0 || busy ? 0.5 : 1 }}
          >
            <Text style={{ color: tokens.primaryForeground, fontFamily: fonts.medium }}>{t("music.action.addCountSongs", { count: picked.length })}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}
