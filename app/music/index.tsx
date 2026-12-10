// /music: Music, opened from the Music row in the Files menu (after Album).
// Chips: Listen now (a 2x2 jump-back grid from the server's recent plays),
// Playlists, Albums (yours above the ones read from song tags), Artists and
// Songs (the whole library, paged; search goes to the server as `q`). Covers
// are /thumb?noraw=1 only. Mirrors web's pages/music.
//
// Until Listen now is pressed once in this workspace on this phone, Music opens
// on its intro (src/music/components/MusicIntro, three slides like the Vault
// intro), whatever the library holds. While the library has no songs, every
// tab shows a compact "No songs yet" whose Get started opens the intro again.
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Icon } from "@/ui/Icon";
import { PromptDialog } from "@/ui/PromptDialog";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { usePullRefresh } from "@/lib/usePullRefresh";
import { playMusicQueue } from "@/player/controller";
import { isMusicNotEnabled, type MusicList, type MusicRecent, type TagAlbum, type TagArtist } from "@/music/api";
import { useMusicHome, useMusicLibrary, useMusicLists, useMusicMutations } from "@/music/hooks";
import { useMusicState, useMusicWorkspace } from "@/music/useMusicEnabled";
import { librarySongToTrack } from "@/music/tracks";
import { isListDownloaded, useMusicListPins } from "@/music/offline";
import { useOfflineStore } from "@/offline/offlineStore";
import { ListRow } from "@/music/components/ListRow";
import { ListCover } from "@/music/components/ListCover";
import { MusicEmpty } from "@/music/components/MusicEmpty";
import { libraryIsEmpty, MusicEmptyLibrary, MusicIntro } from "@/music/components/MusicIntro";
import { hasSeenMusicIntro, markMusicIntroSeen } from "@/music/introSeen";
import { SegmentChips } from "@/music/components/SegmentChips";
import { SongList } from "@/music/components/SongList";
import { songsAndDuration } from "@/music/components/format";

type Tab = "listen" | "playlists" | "albums" | "artists" | "songs";
const TABS: Tab[] = ["listen", "playlists", "albums", "artists", "songs"];

const pushList = (router: ReturnType<typeof useRouter>, id: string) => router.push({ pathname: "/music/lists/[id]", params: { id } });

export default function MusicScreen() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const state = useMusicState();
  const wsId = useMusicWorkspace();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(TABS.includes(params.tab as Tab) ? (params.tab as Tab) : "listen");
  useEffect(() => {
    if (TABS.includes(params.tab as Tab)) setTab(params.tab as Tab);
  }, [params.tab]);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);
  const [naming, setNaming] = useState(false);
  const m = useMusicMutations(wsId);
  // null while the flag is read; `forced` reopens the intro from Get started.
  const [introSeen, setIntroSeen] = useState<{ ws: string; seen: boolean } | null>(null);
  const [forced, setForced] = useState(false);
  useEffect(() => {
    if (!wsId) return;
    let on = true;
    void hasSeenMusicIntro(wsId).then((seen) => { if (on) setIntroSeen({ ws: wsId, seen }); });
    return () => { on = false; };
  }, [wsId]);
  const seenHere = introSeen && introSeen.ws === wsId ? introSeen.seen : null;
  const openIntro = () => setForced(true);

  const chips = useMemo(
    () => [
      { key: "listen" as const, label: t("music.label.listenNow") },
      { key: "playlists" as const, label: t("music.label.playlists") },
      { key: "albums" as const, label: t("music.label.albums") },
      { key: "artists" as const, label: t("music.label.artists") },
      { key: "songs" as const, label: t("music.label.songs") },
    ],
    [t],
  );

  const toggleSearch = () => {
    if (searching) {
      setSearching(false);
      setQ("");
    } else {
      setSearching(true);
      setTab("songs");
    }
  };

  const create = (raw: string) => {
    setNaming(false);
    const title = raw.trim();
    if (!title) return;
    m.create.mutate(
      { kind: "playlist", title },
      {
        onSuccess: (list) => pushList(router, list.id),
        onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
      },
    );
  };

  if (state === "on" && wsId && (forced || seenHere === false)) {
    const listenNow = () => {
      void markMusicIntroSeen(wsId);
      setIntroSeen({ ws: wsId, seen: true });
      setForced(false);
      setTab("listen");
    };
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <MusicIntro key={wsId} wsId={wsId} onListenNow={listenNow} onClose={() => (forced ? setForced(false) : router.back())} onOpenFiles={() => router.navigate("/")} />
      </>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["top", "bottom"]}>
      <Stack.Screen options={{ headerShown: false }} />
      <View className="flex-row items-center gap-1 px-2 pt-1">
        <Pressable testID="music-back" accessibilityRole="button" accessibilityLabel={t("common.back")} onPress={() => router.back()} hitSlop={8} className="h-11 w-11 items-center justify-center">
          <Icon name="chevron-back" size={24} color={tokens.foreground} />
        </Pressable>
        {searching ? (
          <TextInput
            testID="music-search-input"
            autoFocus
            value={q}
            onChangeText={setQ}
            placeholder={t("music.placeholder.searchYourSongs")}
            placeholderTextColor={tokens.mutedForeground}
            returnKeyType="search"
            className="h-10 min-w-0 flex-1 rounded-lg bg-muted px-3 text-[15px] text-foreground"
          />
        ) : (
          <Text className="min-w-0 flex-1 text-[24px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header" numberOfLines={1}>{t("music.label.music")}</Text>
        )}
        <Pressable testID="music-search-button" accessibilityRole="button" accessibilityLabel={searching ? t("music.accessibility.clearSearch") : t("music.accessibility.search")} onPress={toggleSearch} hitSlop={8} className="h-11 w-11 items-center justify-center">
          <Icon name={searching ? "close" : "search"} size={22} color={tokens.foreground} />
        </Pressable>
        {!searching ? (
          <Pressable testID={tab === "albums" ? "music-new-album" : "music-new-playlist"} accessibilityRole="button" accessibilityLabel={tab === "albums" ? t("music.action.newAlbum") : t("music.action.newPlaylist")} onPress={() => (tab === "albums" ? router.push("/music/new-album") : setNaming(true))} hitSlop={8} className="h-11 w-11 items-center justify-center">
            <Icon name="add" size={26} color={tokens.foreground} />
          </Pressable>
        ) : null}
      </View>

      {state === "loading" || (state === "on" && !!wsId && seenHere === null) ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator testID="music-loading" accessibilityLabel={t("common.status.loading")} /></View>
      ) : state === "off" || !wsId ? (
        <MusicEmpty testID="music-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />
      ) : (
        <View className="flex-1" key={wsId}>
          <SegmentChips segments={chips} active={tab} onPick={setTab} />
          {tab === "listen" ? <ListenTab wsId={wsId} onGetStarted={openIntro} /> : tab === "playlists" ? <PlaylistsTab wsId={wsId} onNew={() => setNaming(true)} onGetStarted={openIntro} /> : tab === "albums" ? <AlbumsTab wsId={wsId} onGetStarted={openIntro} /> : tab === "artists" ? <ArtistsTab wsId={wsId} onGetStarted={openIntro} /> : (
            <SongsTab wsId={wsId} q={debounced} onGetStarted={openIntro} />
          )}
        </View>
      )}
      <PromptDialog
        visible={naming}
        title={t("music.heading.newPlaylist")}
        placeholder={t("music.placeholder.playlistName")}
        confirmLabel={t("common.action.create")}
        onCancel={() => setNaming(false)}
        onSubmit={create}
      />
    </SafeAreaView>
  );
}

function Loading() {
  const t = useT();
  return <View className="flex-1 items-center justify-center"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>;
}

/** A failed read: Music switched off here (no retry), else the failed-load state with Try again. */
function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useT();
  if (isMusicNotEnabled(error)) return <MusicEmpty testID="music-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />;
  return <MusicEmpty testID="music-error" icon="alert-circle-outline" title={t("common.error.weCouldntLoadThis")} description={t("music.description.yourSongsAreStillHere")} onRetry={onRetry} />;
}

/** True once Listen now's counts say the library has no songs (the home read is shared and cached). */
function useLibraryEmpty(wsId: string): boolean {
  return libraryIsEmpty(useMusicHome(wsId).data);
}

function SongsTab({ wsId, q, onGetStarted }: { wsId: string; q: string; onGetStarted: () => void }) {
  const t = useT();
  const empty = useLibraryEmpty(wsId);
  if (empty && !q) return <MusicEmptyLibrary onGetStarted={onGetStarted} />;
  return (
    <View className="flex-1" testID="music-tab-songs">
      <SongList wsId={wsId} params={q ? { q } : {}} sourceName={t("music.label.songs")} emptyTitle={t("music.empty.noSongsFound")} emptyBody={t("common.description.checkTheSpellingOrTryOtherWords")} />
    </View>
  );
}

function ListenTab({ wsId, onGetStarted }: { wsId: string; onGetStarted: () => void }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const home = useMusicHome(wsId);
  const pull = usePullRefresh(() => home.refetch());
  if (home.isLoading) return <Loading />;
  if (home.isError) return <Failed error={home.error} onRetry={() => void home.refetch()} />;
  if (libraryIsEmpty(home.data)) return <MusicEmptyLibrary onGetStarted={onGetStarted} />;
  const recent = (home.data?.recent ?? []).slice(0, 4);
  const open = (r: MusicRecent) => {
    if (r.kind === "list") pushList(router, r.list.id);
    else void playMusicQueue([librarySongToTrack(r.song)], r.song.file_id, t("music.label.listenNow"));
  };
  return (
    <ScrollView testID="music-listen" contentContainerStyle={{ padding: 16, paddingBottom: 32, flexGrow: 1 }} refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}>
      {recent.length === 0 ? (
        <MusicEmpty testID="music-recent-empty" inset={false} title={t("music.empty.nothingPlayedYet")} description={t("music.description.songsAndPlaylistsYouPlayShowUpHere")} />
      ) : (
        <>
          <Text className="mb-3 text-[18px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{t("music.heading.jumpBackIn")}</Text>
          <View className="flex-row flex-wrap" style={{ gap: 12 }}>
            {recent.map((r) => {
              const id = r.kind === "list" ? r.list.id : r.song.file_id;
              const title = r.kind === "list" ? r.list.title : r.song.title || r.song.name.replace(/\.[^.]+$/, "");
              const ids = r.kind === "list" ? r.list.cover_file_ids : [r.song.file_id];
              return (
                <Pressable key={`${r.kind}-${id}`} testID={`music-recent-${id}`} accessibilityRole="button" accessibilityLabel={title} onPress={() => open(r)} style={{ width: "47.5%" }}>
                  <View className="aspect-square w-full overflow-hidden rounded-2xl">
                    <ListCover fileIds={ids} size={160} radius={16} />
                  </View>
                  <Text className="mt-1.5 text-[14px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
    </ScrollView>
  );
}

function PlaylistsTab({ wsId, onNew, onGetStarted }: { wsId: string; onNew: () => void; onGetStarted: () => void }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const lists = useMusicLists(wsId, "playlist");
  const pull = usePullRefresh(() => lists.refetch());
  const listPins = useMusicListPins();
  const savedIds = useOfflineStore((s) => s.savedFileIds);
  const empty = useLibraryEmpty(wsId);
  if (lists.isLoading) return <Loading />;
  if (lists.isError) return <Failed error={lists.error} onRetry={() => void lists.refetch()} />;
  if (empty && (lists.data ?? []).length === 0) return <MusicEmptyLibrary onGetStarted={onGetStarted} />;
  return (
    <FlatList
      testID="music-playlists"
      data={lists.data ?? []}
      keyExtractor={(l: MusicList) => l.id}
      renderItem={({ item }) => (
        <ListRow
          testID={`music-list-${item.id}`}
          coverIds={item.cover_file_ids}
          title={item.title}
          subtitle={songsAndDuration(t, item.song_count, item.duration_ms)}
          downloaded={isListDownloaded(listPins[item.id], savedIds)}
          onPress={() => pushList(router, item.id)}
        />
      )}
      ListEmptyComponent={
        <MusicEmpty
          testID="music-playlists-empty"
          icon="list-outline"
          title={t("music.empty.noPlaylistsYet")}
          description={t("music.description.noPlaylistsYet")}
          primary={{ label: t("music.action.newPlaylist"), onPress: onNew, testID: "music-new-empty" }}
        />
      }
      contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
    />
  );
}

function SectionTitle({ children }: { children: string }) {
  return <Text className="px-4 pb-1 pt-4 text-[13px] uppercase text-muted-foreground" style={{ fontFamily: fonts.medium }} accessibilityRole="header">{children}</Text>;
}

function AlbumsTab({ wsId, onGetStarted }: { wsId: string; onGetStarted: () => void }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const mine = useMusicLists(wsId, "album");
  const tags = useMusicLibrary(wsId, "albums");
  const empty = useLibraryEmpty(wsId);
  const pull = usePullRefresh(async () => { await Promise.all([mine.refetch(), tags.refetch()]); });
  const tagAlbums = useMemo(() => tags.data?.pages.flatMap((p) => p.items as TagAlbum[]) ?? [], [tags.data]);
  const listPins = useMusicListPins();
  const savedIds = useOfflineStore((s) => s.savedFileIds);
  if (mine.isLoading || tags.isLoading) return <Loading />;
  const retryAlbums = () => { void mine.refetch(); void tags.refetch(); };
  if (mine.isError) return <Failed error={mine.error} onRetry={retryAlbums} />;
  if (tags.isError) return <Failed error={tags.error} onRetry={retryAlbums} />;
  const yours = mine.data ?? [];
  if (empty && yours.length === 0) return <MusicEmptyLibrary onGetStarted={onGetStarted} />;
  return (
    <ScrollView
      testID="music-albums"
      contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
    >
      {yours.length > 0 ? <SectionTitle>{t("music.heading.yourAlbums")}</SectionTitle> : null}
      {yours.map((a) => (
        <ListRow key={a.id} testID={`music-list-${a.id}`} coverIds={a.cover_file_ids} title={a.title} subtitle={[a.artist, songsAndDuration(t, a.song_count, a.duration_ms)].filter(Boolean).join(" · ")} downloaded={isListDownloaded(listPins[a.id], savedIds)} onPress={() => pushList(router, a.id)} />
      ))}
      <SectionTitle>{t("music.heading.fromYourSongTags")}</SectionTitle>
      {tagAlbums.length === 0 ? (
        yours.length === 0 ? <MusicEmpty testID="music-albums-empty" icon="albums-outline" compact fill={false} title={t("music.empty.noAlbumsYet")} description={t("music.description.noAlbumsInYourSongTags")} /> : <Text className="px-4 py-2 text-[14px] text-muted-foreground">{t("music.description.noAlbumsInYourSongTags")}</Text>
      ) : (
        tagAlbums.map((a) => (
          <ListRow
            key={a.key}
            testID={`music-tag-album-${a.key}`}
            coverIds={[a.cover_file_id]}
            title={a.album || t("music.label.unknownAlbum")}
            subtitle={[a.artist || t("music.label.unknownArtist"), a.year ? String(a.year) : "", t("music.label.countSongs", { count: a.song_count })].filter(Boolean).join(" · ")}
            onPress={() => router.push({ pathname: "/music/albums/[key]", params: { key: a.key } })}
          />
        ))
      )}
    </ScrollView>
  );
}

function ArtistsTab({ wsId, onGetStarted }: { wsId: string; onGetStarted: () => void }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const lib = useMusicLibrary(wsId, "artists");
  const pull = usePullRefresh(() => lib.refetch());
  const artists = useMemo(() => lib.data?.pages.flatMap((p) => p.items as TagArtist[]) ?? [], [lib.data]);
  const empty = useLibraryEmpty(wsId);
  if (lib.isLoading) return <Loading />;
  if (lib.isError) return <Failed error={lib.error} onRetry={() => void lib.refetch()} />;
  if (empty && artists.length === 0) return <MusicEmptyLibrary onGetStarted={onGetStarted} />;
  return (
    <FlatList
      testID="music-artists"
      data={artists}
      keyExtractor={(a) => a.key}
      renderItem={({ item }) => (
        <ListRow
          testID={`music-artist-${item.key}`}
          coverIds={[item.cover_file_id]}
          roundCover
          title={item.artist || t("music.label.unknownArtist")}
          subtitle={`${t("music.label.countAlbums", { count: item.album_count })} · ${t("music.label.countSongs", { count: item.song_count })}`}
          onPress={() => router.push({ pathname: "/music/artists/[key]", params: { key: item.key } })}
        />
      )}
      ListEmptyComponent={<MusicEmpty testID="music-artists-empty" icon="people-outline" title={t("music.empty.noArtistsYet")} description={t("music.description.songsWithAnArtistTagShowUpHere")} />}
      onEndReached={() => { if (lib.hasNextPage && !lib.isFetchingNextPage) void lib.fetchNextPage(); }}
      onEndReachedThreshold={0.6}
      contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
    />
  );
}
