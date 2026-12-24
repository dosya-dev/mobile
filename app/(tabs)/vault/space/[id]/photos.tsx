import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Text } from "@/ui/Text";
import { Icon } from "@/ui/Icon";
import { ErrorText } from "@/ui/ErrorText";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { useVault } from "@/vault/store";
import { UnlockCard } from "@/vault/ui/UnlockCard";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { useAlbumVaultEnabled } from "@/vault/album/enabled";
import { monthKey, type PhotoIndexEntry } from "@/vault/album/format.generated";
import { useVaultAlbumSession, useVaultBackfill, useVaultIndex, useVaultTrips, type BackfillState } from "@/vault/album/hooks";
import { VaultThumb } from "@/vault/album/VaultThumb";
import { PhotoSections, VaultAlbumUnavailable, monthLabel, openVaultPhoto, photoDateLabel, rangeLabel, useVaultSpaceOpen, type PhotoGroup } from "@/vault/album/ui";
import type { DeviceTrip } from "@/lib/placesCore.generated";

/** Newest first; ties by file id so the grid never shuffles between renders. */
function byTakenDesc(a: PhotoIndexEntry, b: PhotoIndexEntry): number {
  return b.taken_at - a.taken_at || (a.fileId < b.fileId ? -1 : a.fileId > b.fileId ? 1 : 0);
}

/** The "Preparing photos" bar while the backfill runs, or the Wi-Fi wait. */
function PreparingBar({ state }: { state: BackfillState }) {
  const t = useT();
  const { tokens } = useColorTheme();
  if (state.paused === "wifi") {
    return (
      <View testID="vault-preparing-wifi" className="mx-4 mt-2 flex-row items-center gap-2 rounded-xl bg-muted px-3 py-2.5" accessibilityLiveRegion="polite">
        <Icon name="wifi" size={16} color={tokens.mutedForeground} />
        <Text className="flex-1 text-[13px] text-muted-foreground">{t("vault.album.preparingWifi")}</Text>
      </View>
    );
  }
  if (!state.running) return null;
  return (
    <View testID="vault-preparing" className="mx-4 mt-2 flex-row items-center gap-2 rounded-xl bg-muted px-3 py-2.5" accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={tokens.mutedForeground} />
      <Text className="flex-1 text-[13px] text-muted-foreground">{t("vault.album.preparing", { done: state.done, total: state.total })}</Text>
    </View>
  );
}

function TripCard({ spaceId, trip, cover, active, onPress }: { spaceId: string; trip: DeviceTrip; cover: PhotoIndexEntry | undefined; active: boolean; onPress: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const place = trip.title_places.length > 0 ? trip.title_places.join(" · ") : t("vault.album.unnamedPlace");
  return (
    <Pressable
      testID={`vault-trip-${trip.id}`}
      accessibilityRole="button"
      accessibilityLabel={t("vault.album.tripPhotos", { place })}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className="me-3 w-[156px] overflow-hidden rounded-2xl border bg-card"
      style={{ borderColor: active ? tokens.primary : tokens.border }}
    >
      {cover ? <VaultThumb spaceId={spaceId} entry={cover} size={156} label={place} decorative testID={`vault-trip-cover-${trip.id}`} /> : <View style={{ height: 156 }} className="bg-muted" />}
      <View className="px-2.5 py-2">
        <Text className="text-[13.5px] text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{place}</Text>
        <Text className="text-[12px] text-muted-foreground" numberOfLines={1}>{rangeLabel(trip.from, trip.to)}</Text>
        <Text className="text-[12px] text-muted-foreground" numberOfLines={1}>{t("album.label.countPhotos", { count: trip.count })}</Text>
      </View>
    </Pressable>
  );
}

/** Photos inside a Vault Space (B3): trips, then a month grid, newest first. */
export default function VaultPhotosScreen() {
  const t = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const status = useVault((s) => s.status);
  const enabled = useAlbumVaultEnabled(id);
  const here = useVaultSpaceOpen(id);
  useVaultAlbumSession();
  const index = useVaultIndex(id, enabled);
  const backfill = useVaultBackfill(id, enabled);
  const { trips } = useVaultTrips(index.data);
  const [tripId, setTripId] = useState<string | null>(null);

  const byId = useMemo(() => new Map((index.data ?? []).map((e) => [e.fileId, e])), [index.data]);
  const trip = tripId ? trips.find((x) => x.id === tripId) ?? null : null;

  const groups = useMemo<PhotoGroup[]>(() => {
    const all = (index.data ?? []).slice();
    const wanted = trip ? new Set(trip.items) : null;
    const list = (wanted ? all.filter((e) => wanted.has(e.fileId)) : all).sort(byTakenDesc);
    const out: PhotoGroup[] = [];
    for (const e of list) {
      const k = monthKey(e.taken_at);
      const last = out[out.length - 1];
      if (last && last.key === k) last.entries.push(e);
      else out.push({ key: k, label: monthLabel(k), entries: [e] });
    }
    return out;
  }, [index.data, trip]);

  if (!here) return <View className="flex-1 bg-background" />;

  if (status !== "unlocked") {
    return (
      <View className="flex-1 bg-background px-5">
        <Stack.Screen options={{ headerShown: true, title: t("vault.album.photos") }} />
        <UnlockCard />
      </View>
    );
  }

  const header = (
    <View>
      <PreparingBar state={backfill} />
      {index.isError && index.data ? <ErrorText testID="vault-photos-stale" className="px-4 py-3 text-sm text-destructive">{t("vault.album.loadError")}</ErrorText> : null}
      {trips.length > 0 ? (
        <View className="pt-3">
          <Text accessibilityRole="header" className="px-4 pb-2 text-[15px] text-foreground" style={{ fontFamily: fonts.bold }}>{t("vault.album.trips")}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16 }}>
            {trips.map((x) => (
              <TripCard key={x.id} spaceId={id} trip={x} cover={byId.get(x.cover)} active={x.id === tripId} onPress={() => setTripId(x.id === tripId ? null : x.id)} />
            ))}
          </ScrollView>
        </View>
      ) : null}
      {trip ? (
        <View className="flex-row px-4 pt-3">
          <Pressable
            testID="vault-all-photos"
            accessibilityRole="button"
            onPress={() => setTripId(null)}
            className="flex-row items-center gap-1.5 rounded-full border px-3 py-1.5"
            style={{ borderColor: tokens.border }}
          >
            <Icon name="close" size={14} color={tokens.foreground} />
            <Text className="text-[13px] text-foreground" style={{ fontFamily: fonts.medium }}>{t("vault.album.allPhotos")}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  return (
    <View className="flex-1 bg-background" testID="vault-photos-screen">
      <Stack.Screen options={{ headerShown: true, title: t("vault.album.photos") }} />
      {!enabled ? <VaultAlbumUnavailable t={t} /> : index.isLoading ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator color={tokens.mutedForeground} /></View>
      ) : index.isError && !index.data ? (
        // Nothing read: a failed load, never "no photos".
        <ErrorState testID="vault-photos-error" icon="images-outline" cards="photos" title={t("vault.album.loadErrorTitle")} body={t("vault.description.yourFilesAreStillEncryptedAndSafe")} onRetry={() => void index.refetch()} />
      ) : (
        <PhotoSections
          testID="vault-photos-grid"
          spaceId={id}
          groups={groups}
          header={header}
          labelFor={(e) => t("vault.album.openPhoto", { name: photoDateLabel(e) })}
          onPress={(e) => void openVaultPhoto(router, id, e)}
          empty={<AlbumEmpty testID="vault-photos-empty" icon="images-outline" title={t("vault.album.noPhotos")} description={t("vault.album.noPhotosHint")} />}
        />
      )}
    </View>
  );
}
