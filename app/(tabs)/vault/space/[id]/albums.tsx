import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Text } from "@/ui/Text";
import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorText";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { LAYOUT_LABEL_KEY } from "@/album/layout";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { useVault } from "@/vault/store";
import { UnlockCard } from "@/vault/ui/UnlockCard";
import { useAlbumVaultEnabled } from "@/vault/album/enabled";
import type { PhotoIndexEntry, VaultAlbum } from "@/vault/album/format.generated";
import { useVaultAlbumSession, useVaultAlbums, useVaultBackfill, useVaultCanWrite, useVaultIndex } from "@/vault/album/hooks";
import { VaultThumb } from "@/vault/album/VaultThumb";
import { NewVaultAlbumSheet } from "@/vault/album/NewVaultAlbumSheet";
import { ReadOnlyNote, VaultAlbumUnavailable, coverOf, useVaultSpaceOpen } from "@/vault/album/ui";

function AlbumRow({ spaceId, album, byId, onPress }: { spaceId: string; album: VaultAlbum; byId: Map<string, PhotoIndexEntry>; onPress(): void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const cover = coverOf(album, byId);
  // Ids with no index entry (not prepared yet, or gone) are not counted or drawn.
  const count = album.items.reduce((n, id) => n + (byId.has(id) ? 1 : 0), 0);
  return (
    <Pressable
      testID={`vault-album-${album.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${album.title}, ${t("album.label.countPhotos", { count })}`}
      onPress={onPress}
      className="mx-4 mb-3 flex-row items-center gap-3 rounded-2xl border bg-card p-2.5"
      style={{ borderColor: tokens.border }}
    >
      <View className="h-16 w-16 overflow-hidden rounded-xl bg-muted">
        {cover ? <VaultThumb spaceId={spaceId} entry={cover} size={64} label={album.title} decorative /> : null}
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1}>{album.title}</Text>
        <Text className="text-[13px] text-muted-foreground">{t("album.label.countPhotos", { count })}</Text>
      </View>
      <View className="rounded-full bg-muted px-2.5 py-1">
        <Text className="text-[12px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{t(LAYOUT_LABEL_KEY[album.layout])}</Text>
      </View>
      <Icon name="chevron-forward" size={18} color={tokens.mutedForeground} />
    </Pressable>
  );
}

/** Albums inside a Vault Space (B3). */
export default function VaultAlbumsScreen() {
  const t = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const status = useVault((s) => s.status);
  const enabled = useAlbumVaultEnabled(id);
  const here = useVaultSpaceOpen(id);
  useVaultAlbumSession();
  // Albums is one of the two views that start the once-per-open backfill.
  useVaultBackfill(id, enabled);
  const albums = useVaultAlbums(id, enabled);
  const index = useVaultIndex(id, enabled);
  const canWrite = useVaultCanWrite(id);
  const [creating, setCreating] = useState(false);
  const byId = useMemo(() => new Map((index.data ?? []).map((e) => [e.fileId, e])), [index.data]);

  const open = (albumId: string) => router.push({ pathname: "/vault/space/[id]/album/[albumId]", params: { id, albumId } });

  if (!here) return <View className="flex-1 bg-background" />;

  if (status !== "unlocked") {
    return (
      <View className="flex-1 bg-background px-5">
        <Stack.Screen options={{ headerShown: true, title: t("vault.album.albums") }} />
        <UnlockCard />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background" testID="vault-albums-screen">
      <Stack.Screen options={{ headerShown: true, title: t("vault.album.albums") }} />
      {!enabled ? <VaultAlbumUnavailable t={t} /> : albums.isLoading ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator color={tokens.mutedForeground} /></View>
      ) : albums.isError && !albums.data ? (
        // Nothing read: a failed load, never "no albums".
        <ErrorState testID="vault-albums-error" icon="albums-outline" cards="photos" title={t("album.error.weCouldntLoadYourAlbums")} body={t("vault.description.yourFilesAreStillEncryptedAndSafe")} onRetry={() => void albums.refetch()} />
      ) : (
        <FlatList
          data={albums.data ?? []}
          keyExtractor={(a) => a.id}
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
          ListHeaderComponent={
            <View className="pt-2">
              {!canWrite ? <ReadOnlyNote t={t} /> : null}
              {albums.isError ? <ErrorText testID="vault-albums-stale" className="px-4 py-3 text-sm text-destructive">{t("vault.album.loadError")}</ErrorText> : null}
              {canWrite && (albums.data?.length ?? 0) > 0 ? (
                <View className="px-4 pb-3">
                  <Button testID="vault-new-album" title={t("vault.album.newAlbum")} variant="ghost" onPress={() => setCreating(true)} />
                </View>
              ) : null}
            </View>
          }
          renderItem={({ item }) => <AlbumRow spaceId={id} album={item} byId={byId} onPress={() => open(item.id)} />}
          ListEmptyComponent={
            <AlbumEmpty
              testID="vault-albums-empty"
              icon="albums-outline"
              title={t("vault.album.noAlbums")}
              description={t("vault.album.noAlbumsHint")}
              primary={canWrite ? { label: t("vault.album.newAlbum"), onPress: () => setCreating(true), testID: "vault-new-album" } : undefined}
            >
              <Text testID="vault-albums-privacy" className="text-[12.5px] leading-[18px] text-muted-foreground">{t("vault.album.privacyNote")}</Text>
            </AlbumEmpty>
          }
        />
      )}
      {canWrite ? (
        <NewVaultAlbumSheet
          visible={creating}
          spaceId={id}
          onClose={() => setCreating(false)}
          onCreated={(album) => {
            setCreating(false);
            open(album.id);
          }}
        />
      ) : null}
    </View>
  );
}
