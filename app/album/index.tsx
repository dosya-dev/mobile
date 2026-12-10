// /album: the Album screen, opened from the Album row in the Files menu (right
// after Personas). Top tabs: Photos (the timeline without archived photos,
// with chips), Albums, People (/personas), Places (trip cards; a card opens
// /album/places/[id]) and Archive. The map stays in the Files menu. The
// first visit per workspace on this phone opens the intro (/album/onboarding);
// later visits open its People step on its own, once per app launch, while
// Personas still needs the Vault passphrase.
// Where search inside Album is on, a search icon on the Photos tab opens
// /album/search. Where Memories are on, the Memories strip sits above the
// chips (only when there is a card) and a settings icon beside search opens
// /album/memories-settings (always, so a person who turned Memories off can
// turn them back on). Mirrors web's pages/album/layout.tsx and photos.tsx.
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useRouter } from "expo-router";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { formatNumber } from "@/lib/format-locale";
import { PLACES_MAX_ITEMS } from "@/album/api";
import { usePermissions } from "@/workspace/usePermissions";
import { usePullRefresh } from "@/lib/usePullRefresh";
import type { LibraryFilter, LibraryScope } from "@/library/api";
import { useAlbumMemoriesEnabled, useAlbumSearchEnabled, useAlbumState, useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { MemoriesStrip } from "@/album/memories/MemoriesStrip";
import { useAlbumMutations, useAlbums, usePlaceTrips } from "@/album/hooks";
import { claimAlbumPeopleStep, hasSeenAlbumOnboarding } from "@/album/onboardingState";
import { useAlbumPeopleStep } from "@/album/useAlbumPeopleStep";
import { AlbumTabs, type AlbumTab, type AlbumTabKey } from "@/album/components/AlbumTabs";
import { PhotoChips } from "@/album/components/PhotoChips";
import { layoutOf, type AlbumLayout } from "@/album/layout";
import type { MessageKey } from "@/i18n/keys";
import { AlbumCard } from "@/album/components/AlbumCard";
import { PlaceCard } from "@/album/components/PlaceCard";
import { NewAlbumSheet } from "@/album/components/NewAlbumSheet";
import { AddToAlbumSheet } from "@/album/components/AddToAlbumSheet";
import { AlbumEmpty, SelectionBar, TimelineGrid, useSelection } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";

export default function AlbumScreen() {
  const t = useT();
  const router = useRouter();
  const state = useAlbumState();
  const { wsId } = useAlbumWorkspace();
  const [tab, setTab] = useState<AlbumTab>("photos");

  const peopleMode = useAlbumPeopleStep(wsId ?? "")?.mode ?? null;

  // The intro, once per workspace on this phone. It marks itself seen as it
  // opens, so leaving it any way never brings it back. After that, while
  // Personas still needs setting up (no Vault passphrase yet, or locked), its
  // People step opens on its own, at most once per app launch.
  useEffect(() => {
    if (state !== "on" || !wsId) return;
    let alive = true;
    void hasSeenAlbumOnboarding(wsId).then((seen) => {
      if (!alive) return;
      // The full intro carries People this launch, and claiming also keeps a
      // re-run (the People mode settling) from opening it twice.
      if (!seen) {
        if (claimAlbumPeopleStep(wsId)) router.push({ pathname: "/album/onboarding", params: { ws: wsId } });
      } else if (peopleMode === "setup" && claimAlbumPeopleStep(wsId)) {
        router.push({ pathname: "/album/onboarding", params: { ws: wsId, only: "people" } });
      }
    });
    return () => {
      alive = false;
    };
  }, [state, wsId, router, peopleMode]);

  const pick = (key: AlbumTabKey) => {
    if (key === "people") router.push("/personas");
    else setTab(key);
  };

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: t("album.label.album") }} />
      {state === "loading" ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator testID="album-loading" accessibilityLabel={t("common.status.loading")} /></View>
      ) : state === "off" || !wsId ? (
        <AlbumEmpty testID="album-off" icon="images-outline" title={t("album.empty.albumIsNotAvailableInThisWorkspace")} />
      ) : (
        <View className="flex-1" key={wsId}>
          <AlbumTabs active={tab} onPick={pick} />
          {tab === "photos" ? <PhotosTab wsId={wsId} /> : tab === "albums" ? <AlbumsTab wsId={wsId} /> : tab === "places" ? <PlacesTab wsId={wsId} /> : <ArchiveTab wsId={wsId} />}
        </View>
      )}
    </SafeAreaView>
  );
}

/** A "Select" text button at the end of a tab's toolbar. */
function SelectButton({ onPress }: { onPress: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  return (
    <Pressable testID="album-select" accessibilityRole="button" onPress={onPress} hitSlop={10} className="min-h-[44px] justify-center px-4">
      <Text className="text-[14px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("files.action.select")}</Text>
    </Pressable>
  );
}

/** The Photos tab's search icon: opens /album/search. Only where search inside Album is on. */
function SearchButton() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  return (
    <Pressable
      testID="album-search-open"
      accessibilityRole="button"
      accessibilityLabel={t("album.search.label")}
      onPress={() => router.push("/album/search")}
      hitSlop={10}
      className="min-h-[44px] justify-center ps-3"
    >
      <Icon name="search" size={20} color={tokens.foreground} />
    </Pressable>
  );
}

/** The Photos tab's Memories settings icon: opens /album/memories-settings. Only where Memories are on. */
function MemoriesSettingsButton() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  return (
    <Pressable
      testID="album-memories-settings"
      accessibilityRole="button"
      accessibilityLabel={t("album.memories.settings")}
      onPress={() => router.push("/album/memories-settings")}
      hitSlop={10}
      className="min-h-[44px] justify-center ps-3"
    >
      <Icon name="options-outline" size={21} color={tokens.foreground} />
    </Pressable>
  );
}

function PhotosTab({ wsId }: { wsId: string }) {
  const t = useT();
  const searchOn = useAlbumSearchEnabled();
  const memoriesOn = useAlbumMemoriesEnabled();
  const [filter, setFilter] = useState<LibraryFilter | null>(null);
  const scope = useMemo<LibraryScope>(() => (filter ? { archived: "exclude", filter } : { archived: "exclude" }), [filter]);
  const sel = useSelection();
  const [adding, setAdding] = useState(false);
  const m = useAlbumMutations(wsId);

  const archive = () => {
    const ids = sel.ids;
    m.archive.mutate(ids, {
      onSuccess: () => {
        toast(t("album.status.movedToArchive"));
        sel.stop();
      },
      onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
    });
  };

  return (
    <View className="flex-1" testID="album-photos">
      {memoriesOn && !sel.selecting ? <MemoriesStrip wsId={wsId} /> : null}
      <View className="flex-row items-center">
        <View className="min-w-0 flex-1"><PhotoChips value={filter} onChange={setFilter} /></View>
        {sel.selecting || !memoriesOn ? null : <MemoriesSettingsButton />}
        {sel.selecting || !searchOn ? null : <SearchButton />}
        {sel.selecting ? null : <SelectButton onPress={sel.start} />}
      </View>
      <TimelineGrid
        wsId={wsId}
        scope={scope}
        kind={filter ? "photos" : "media"}
        selecting={sel.selecting}
        selected={sel.selected}
        onToggle={sel.toggle}
        viewerTitle={t("common.label.photos")}
      />
      {sel.selecting ? (
        <SelectionBar
          count={sel.ids.length}
          onCancel={sel.stop}
          actions={[
            { id: "add-to-album", label: t("album.action.addToAlbum"), icon: "albums-outline", onPress: () => setAdding(true) },
            { id: "archive", label: t("album.action.archive"), icon: "archive-outline", onPress: archive },
          ]}
        />
      ) : null}
      <AddToAlbumSheet visible={adding} wsId={wsId} fileIds={sel.ids} onClose={() => setAdding(false)} onAdded={sel.stop} />
    </View>
  );
}

function AlbumsTab({ wsId }: { wsId: string }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const albums = useAlbums(wsId);
  const pull = usePullRefresh(() => albums.refetch());
  const [naming, setNaming] = useState(false);
  const [kind, setKind] = useState<AlbumLayout | null>(null);
  const all = albums.data ?? [];
  const shown = kind ? all.filter((a) => layoutOf(a) === kind) : all;
  // An album is a folder: a role that may not create folders gets no New album (the server would refuse).
  const canCreate = usePermissions().can("create_folders");

  let body;
  if (albums.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator /></View>;
  } else if (albums.isError) {
    body = (
      <ErrorState
        testID="album-list-error"
        icon="albums-outline"
        cards="photos"
        title={t("album.error.weCouldntLoadYourAlbums")}
        body={t("album.memories.errorBody")}
        onRetry={() => void albums.refetch()}
      />
    );
  } else {
    body = (
      <FlatList
        testID="album-list"
        // An odd count gets a blank partner, so the last card keeps its column's width.
        data={padPairs(shown)}
        keyExtractor={(a, i) => a?.id ?? `pad-${i}`}
        numColumns={2}
        columnWrapperStyle={{ gap: 12 }}
        contentContainerStyle={{ gap: 20, paddingHorizontal: 16, paddingBottom: 32, paddingTop: 12, flexGrow: 1 }}
        renderItem={({ item }) =>
          item ? (
            <AlbumCard album={item} onPress={() => router.push({ pathname: "/album/[id]", params: { id: item.id } })} />
          ) : (
            <View className="flex-1" />
          )
        }
        ListHeaderComponent={
          canCreate && shown.length > 0 ? (
            <Pressable testID="album-new-empty" accessibilityRole="button" onPress={() => setNaming(true)} className="mb-1 min-h-[44px] flex-row items-center gap-2 self-start">
              <Icon name="add" size={20} color={tokens.primaryText} />
              <Text className="text-[15px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("album.label.newAlbum")}</Text>
            </Pressable>
          ) : null
        }
        ListEmptyComponent={
          <AlbumEmpty
            testID="album-list-empty"
            icon="albums-outline"
            inset={false}
            title={kind ? t("album.empty.noAlbumsOfKind", { kind }) : t("album.empty.noAlbumsYet")}
            description={t("album.description.gatherPhotosFromAnyFolderTheyStayWhereTheyAre")}
            primary={canCreate ? { label: t("album.label.newAlbum"), onPress: () => setNaming(true), testID: "album-new-button" } : undefined}
          />
        }
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
      />
    );
  }

  return (
    <View className="flex-1" testID="album-albums">
      {all.length > 0 ? <KindChips albums={all} value={kind} onChange={setKind} /> : null}
      {body}
      <NewAlbumSheet
        visible={naming && canCreate}
        wsId={wsId}
        onClose={() => setNaming(false)}
        onCreated={(album) => router.push({ pathname: "/album/[id]", params: { id: album.id } })}
      />
    </View>
  );
}

const KIND_CHIPS: readonly { key: AlbumLayout; label: MessageKey }[] = [
  { key: "gallery", label: "album.label.kindsGalleries" },
  { key: "trip", label: "album.label.kindsTrips" },
  { key: "story", label: "album.label.kindsStories" },
  { key: "board", label: "album.label.kindsBoards" },
];

/** The Albums tab's kind chips: All plus one per kind, each with its count. A kind with none still shows. */
function KindChips({ albums, value, onChange }: { albums: { layout?: string | null }[]; value: AlbumLayout | null; onChange: (v: AlbumLayout | null) => void }) {
  const t = useT();
  const counts: Record<AlbumLayout, number> = { gallery: 0, trip: 0, story: 0, board: 0 };
  for (const a of albums) counts[layoutOf(a)] += 1;
  const chips: { key: AlbumLayout | null; label: string; count: number }[] = [
    { key: null, label: t("common.label.all"), count: albums.length },
    ...KIND_CHIPS.map((c) => ({ key: c.key, label: t(c.label), count: counts[c.key] })),
  ];
  return (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2 px-4 pt-2.5">
        {chips.map((c) => {
          const on = c.key === value;
          return (
            <Pressable
              key={c.key ?? "all"}
              testID={`album-kind-chip-${c.key ?? "all"}`}
              accessibilityRole="button"
              accessibilityLabel={`${c.label} ${formatNumber(c.count)}`}
              accessibilityState={{ selected: on }}
              onPress={() => onChange(c.key)}
              hitSlop={{ top: 6, bottom: 6 }}
              className={"h-8 flex-row items-center gap-1.5 rounded-full border px-3.5 " + (on ? "border-foreground bg-foreground" : "border-border bg-card")}
            >
              <Text className={"text-[13px] " + (on ? "text-background" : "text-foreground")} style={{ fontFamily: fonts.medium }}>{c.label}</Text>
              <Text className={"text-[13px] " + (on ? "text-background" : "text-muted-foreground")}>{formatNumber(c.count)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/**
 * Trips with camera locations, newest first, as 2-up cards. A card opens the
 * trip's photos grouped by place.
 */
function PlacesTab({ wsId }: { wsId: string }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const trips = usePlaceTrips(wsId);
  const pull = usePullRefresh(() => trips.refetch());

  if (trips.isLoading) {
    return <View className="flex-1 items-center justify-center" testID="album-places"><ActivityIndicator accessibilityLabel={t("common.status.loading")} /></View>;
  }
  if (trips.isError) {
    return (
      <View className="flex-1" testID="album-places">
        <ErrorState
          testID="places-error"
          icon="location-outline"
          cards="photos"
          body={t("album.memories.errorBody")}
          onRetry={() => void trips.refetch()}
        />
      </View>
    );
  }
  const data = trips.data?.trips ?? [];
  const truncated = trips.data?.truncated === true && data.length > 0;
  return (
    <View className="flex-1" testID="album-places">
      <FlatList
        testID="places-list"
        data={padPairs(data)}
        keyExtractor={(trip, i) => trip?.id ?? `pad-${i}`}
        numColumns={2}
        columnWrapperStyle={{ gap: 12 }}
        contentContainerStyle={{ gap: 20, paddingHorizontal: 16, paddingBottom: 32, paddingTop: 12, flexGrow: 1 }}
        renderItem={({ item }) =>
          item ? (
            <PlaceCard trip={item} onPress={() => router.push({ pathname: "/album/places/[id]", params: { id: item.id } })} />
          ) : (
            <View className="flex-1" />
          )
        }
        ListEmptyComponent={
          <AlbumEmpty testID="places-empty" icon="location-outline" inset={false} title={t("album.empty.noPlacesYet")} description={t("album.description.photosAndVideosWithACameraLocationShowUpHere")} />
        }
        ListFooterComponent={
          data.length > 0 && truncated ? (
            <Text testID="places-truncated" className="pt-2 text-center text-xs text-muted-foreground">
              {t("album.label.showingYourNewestPhotosWithAPlace", { count: formatNumber(PLACES_MAX_ITEMS) })}
            </Text>
          ) : null
        }
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
      />
    </View>
  );
}

function ArchiveTab({ wsId }: { wsId: string }) {
  const t = useT();
  const sel = useSelection();
  const m = useAlbumMutations(wsId);
  const unarchive = () => {
    m.unarchive.mutate(sel.ids, {
      onSuccess: () => {
        toast(t("album.status.backInYourPhotos"));
        sel.stop();
      },
      onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
    });
  };
  return (
    <View className="flex-1" testID="album-archive">
      <View className="flex-row items-center">
        <Text className="min-w-0 flex-1 px-4 py-2.5 text-xs leading-4 text-muted-foreground">
          {t("album.description.archivedPhotosAreHiddenFromYourPhotosTimelineOnly")}
        </Text>
        {sel.selecting ? null : <SelectButton onPress={sel.start} />}
      </View>
      <TimelineGrid
        wsId={wsId}
        scope={ARCHIVE_SCOPE}
        kind="media"
        selecting={sel.selecting}
        selected={sel.selected}
        onToggle={sel.toggle}
        viewerTitle={t("album.label.archive")}
        viewerArchiveMode="unarchive"
        empty={<AlbumEmpty testID="album-archive-empty" icon="archive-outline" fill={false} title={t("album.empty.nothingArchivedYet")} description={t("album.description.photosYouArchiveShowUpHere")} />}
      />
      {sel.selecting ? (
        <SelectionBar
          count={sel.ids.length}
          onCancel={sel.stop}
          actions={[{ id: "unarchive", label: t("album.action.unarchive"), icon: "arrow-undo-outline", onPress: unarchive }]}
        />
      ) : null}
    </View>
  );
}

const ARCHIVE_SCOPE: LibraryScope = { archived: "only" };

function padPairs<T>(items: T[]): (T | null)[] {
  return items.length % 2 === 1 ? [...items, null] : items;
}
