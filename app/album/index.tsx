// /album: the Album screen, opened from the Album row in the Files menu (right
// after Personas). Top tabs: Photos (the timeline without archived photos,
// with chips), Albums, People (/personas), Places (trip cards; a card opens
// /album/places/[id]) and Archive. The map stays in the Files menu. The
// first visit per workspace on this phone opens the intro (/album/onboarding);
// later visits open its People step on its own, once per app launch, while
// Personas still needs the Vault passphrase.
// Mirrors web's pages/album/layout.tsx.
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useRouter } from "expo-router";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { PromptDialog } from "@/ui/PromptDialog";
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
import { useAlbumState, useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { useAlbumMutations, useAlbums, usePlaceTrips } from "@/album/hooks";
import { claimAlbumPeopleStep, hasSeenAlbumOnboarding } from "@/album/onboardingState";
import { useAlbumPeopleStep } from "@/album/useAlbumPeopleStep";
import { AlbumTabs, type AlbumTab, type AlbumTabKey } from "@/album/components/AlbumTabs";
import { PhotoChips } from "@/album/components/PhotoChips";
import { AlbumCard } from "@/album/components/AlbumCard";
import { PlaceCard } from "@/album/components/PlaceCard";
import { AddToAlbumSheet } from "@/album/components/AddToAlbumSheet";
import { AlbumEmpty, SelectionBar, TimelineGrid, useSelection } from "@/album/components/TimelineGrid";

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

function PhotosTab({ wsId }: { wsId: string }) {
  const t = useT();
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
      <View className="flex-row items-center">
        <View className="min-w-0 flex-1"><PhotoChips value={filter} onChange={setFilter} /></View>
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
  const m = useAlbumMutations(wsId);
  const pull = usePullRefresh(() => albums.refetch());
  const [naming, setNaming] = useState(false);
  // An album is a folder: a role that may not create folders gets no New album (the server would refuse).
  const canCreate = usePermissions().can("create_folders");

  const create = (raw: string) => {
    setNaming(false);
    const title = raw.trim();
    if (!title) return;
    m.create.mutate(
      { title },
      {
        onSuccess: (album) => router.push({ pathname: "/album/[id]", params: { id: album.id } }),
        onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
      },
    );
  };

  const newButton = <Button testID="album-new-button" title={t("album.label.newAlbum")} onPress={() => setNaming(true)} loading={m.create.isPending} />;

  let body;
  if (albums.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator /></View>;
  } else if (albums.isError) {
    body = (
      <AlbumEmpty icon="alert-circle-outline" title={t("album.error.weCouldNotLoadThis")}>
        <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void albums.refetch()} />
      </AlbumEmpty>
    );
  } else {
    body = (
      <FlatList
        testID="album-list"
        // An odd count gets a blank partner, so the last card keeps its column's width.
        data={padPairs(albums.data ?? [])}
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
          canCreate && (albums.data?.length ?? 0) > 0 ? (
            <Pressable testID="album-new-empty" accessibilityRole="button" onPress={() => setNaming(true)} className="mb-1 min-h-[44px] flex-row items-center gap-2 self-start">
              <Icon name="add" size={20} color={tokens.primaryText} />
              <Text className="text-[15px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("album.label.newAlbum")}</Text>
            </Pressable>
          ) : null
        }
        ListEmptyComponent={
          <AlbumEmpty testID="album-list-empty" icon="albums-outline" title={t("album.empty.noAlbumsYet")} description={t("album.description.gatherPhotosFromAnyFolderTheyStayWhereTheyAre")}>
            {canCreate ? newButton : null}
          </AlbumEmpty>
        }
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={tokens.primary} />}
      />
    );
  }

  return (
    <View className="flex-1" testID="album-albums">
      {body}
      <PromptDialog
        visible={naming && canCreate}
        title={t("album.label.newAlbum")}
        placeholder={t("album.placeholder.albumName")}
        confirmLabel={t("common.action.create")}
        onCancel={() => setNaming(false)}
        onSubmit={create}
      />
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
        <AlbumEmpty icon="alert-circle-outline" title={t("album.error.weCouldNotLoadThis")}>
          <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void trips.refetch()} />
        </AlbumEmpty>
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
          <AlbumEmpty testID="places-empty" icon="location-outline" title={t("album.empty.noPlacesYet")} description={t("album.description.photosAndVideosWithACameraLocationShowUpHere")} />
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
        empty={<AlbumEmpty testID="album-archive-empty" icon="archive-outline" title={t("album.empty.nothingArchivedYet")} />}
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
