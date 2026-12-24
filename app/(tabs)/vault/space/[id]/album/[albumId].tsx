import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, View, useWindowDimensions } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { Icon } from "@/ui/Icon";
import { IconButton } from "@/ui/IconButton";
import { Button } from "@/ui/Button";
import { ActionSheet } from "@/ui/ActionSheet";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { PromptDialog } from "@/ui/PromptDialog";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { LAYOUT_LABEL_KEY } from "@/album/layout";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { useVault } from "@/vault/store";
import { UnlockCard } from "@/vault/ui/UnlockCard";
import { useAlbumVaultEnabled } from "@/vault/album/enabled";
import { TITLE_MAX, dayKey, type AlbumOp, type PhotoIndexEntry, type VaultAlbum, type VaultAlbumLayout } from "@/vault/album/format.generated";
import { useVaultAlbum, useVaultAlbumMutations, useVaultAlbumSession, useVaultCanWrite, useVaultIndex } from "@/vault/album/hooks";
import { VaultThumb } from "@/vault/album/VaultThumb";
import { DayCaption } from "@/vault/album/DayCaption";
import { AddVaultPhotosSheet } from "@/vault/album/AddVaultPhotosSheet";
import { PhotoSections, ReadOnlyNote, VaultAlbumUnavailable, albumErrorMessage, coverOf, dayLabel, openVaultPhoto, photoDateLabel, useVaultSpaceOpen, type PhotoGroup } from "@/vault/album/ui";

/** The album's photos that are in the index, in album order, as UTC day groups (oldest day first, like a story). */
function dayGroups(album: VaultAlbum, byId: Map<string, PhotoIndexEntry>): { key: string; entries: PhotoIndexEntry[] }[] {
  const days = new Map<string, PhotoIndexEntry[]>();
  for (const id of album.items) {
    // Missing from the index: not drawn, and the album file is left as it is.
    const e = byId.get(id);
    if (!e) continue;
    const k = dayKey(e.taken_at);
    const list = days.get(k) ?? [];
    list.push(e);
    days.set(k, list);
  }
  return [...days.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, entries]) => ({ key, entries }));
}

/** One album in a Vault Space (B3): Gallery (day groups) or Story (cover hero and day captions). */
export default function VaultAlbumScreen() {
  const t = useT();
  const { id, albumId } = useLocalSearchParams<{ id: string; albumId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tokens } = useColorTheme();
  const status = useVault((s) => s.status);
  const enabled = useAlbumVaultEnabled(id);
  const here = useVaultSpaceOpen(id);
  useVaultAlbumSession();
  const albumQ = useVaultAlbum(id, albumId, enabled);
  const index = useVaultIndex(id, enabled);
  const canWrite = useVaultCanWrite(id);
  const { mutate, remove } = useVaultAlbumMutations(id);

  const [menu, setMenu] = useState(false);
  const [layoutMenu, setLayoutMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);

  const album = albumQ.data ?? null;
  const byId = useMemo(() => new Map((index.data ?? []).map((e) => [e.fileId, e])), [index.data]);
  const days = useMemo(() => (album ? dayGroups(album, byId) : []), [album, byId]);
  const inAlbum = useMemo(() => new Set(album?.items ?? []), [album]);
  const { width } = useWindowDimensions();

  const run = (op: AlbumOp, done?: (a: VaultAlbum) => void) => {
    if (!album) return;
    mutate.mutate({ albumId: album.id, op }, { onSuccess: (a) => done?.(a), onError: (e) => toast(albumErrorMessage(e, t), "error") });
  };

  const toggle = (e: PhotoIndexEntry) =>
    setSelected((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(e.fileId)) next.delete(e.fileId);
      else next.add(e.fileId);
      return next;
    });

  const onTile = (e: PhotoIndexEntry) => (selected ? toggle(e) : void openVaultPhoto(router, id, e));
  const onLong = canWrite ? (e: PhotoIndexEntry) => { if (!selected) setSelected(new Set([e.fileId])); } : undefined;

  if (!here) {
    return (
      <View className="flex-1 bg-background">
        <Stack.Screen options={{ title: "", headerRight: undefined }} />
      </View>
    );
  }

  if (status !== "unlocked") {
    return (
      <View className="flex-1 bg-background px-5">
        <Stack.Screen options={{ headerShown: true, title: "" }} />
        <UnlockCard />
      </View>
    );
  }

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: album?.title ?? "",
        headerRight: () =>
          canWrite && album ? (
            <IconButton
              testID="vault-album-more"
              accessibilityLabel={t("vault.album.more")}
              onPress={() => setMenu(true)}
              className="h-10 w-10 items-center justify-center"
              icon="ellipsis-horizontal"
              size={22}
              color={tokens.foreground}
              hitSlop={2}
            />
          ) : null,
      }}
    />
  );

  if (!enabled) {
    return (
      <View className="flex-1 bg-background">
        {header}
        <VaultAlbumUnavailable t={t} />
      </View>
    );
  }
  if (albumQ.isLoading || index.isLoading) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        {header}
        <ActivityIndicator color={tokens.mutedForeground} />
      </View>
    );
  }
  if (!album) {
    // A failed read gets Try again; a read that found no such album says it is gone.
    return (
      <View className="flex-1 bg-background">
        {header}
        {albumQ.isError ? (
          <ErrorState testID="vault-album-error" icon="images-outline" cards="photos" title={t("vault.album.loadErrorTitle")} body={t("vault.description.yourFilesAreStillEncryptedAndSafe")} onRetry={() => void albumQ.refetch()} />
        ) : (
          <AlbumEmpty testID="vault-album-gone" icon="images-outline" title={t("album.empty.thisAlbumIsGoneOrNotSharedWithYou")} />
        )}
      </View>
    );
  }

  const story = album.layout === "story";
  const cover = coverOf(album, byId);
  const groups: PhotoGroup[] = days.map((d) => ({
    key: d.key,
    label: dayLabel(d.key),
    extra: story ? (
      <DayCaption day={d.key} text={album.captions[d.key] ?? ""} canWrite={canWrite} onSave={(text) => run({ type: "caption", day: d.key, text })} />
    ) : undefined,
    entries: d.entries,
  }));

  const top = (
    <View>
      {!canWrite ? <ReadOnlyNote t={t} /> : null}
      {story && cover ? (
        <View testID="vault-story-hero" className="mb-1">
          <View style={{ height: Math.round(width * 0.62), overflow: "hidden" }} className="items-center justify-center">
            <VaultThumb spaceId={id} entry={cover} size={width} label={album.title} decorative />
          </View>
          <View className="px-4 pt-3">
            <Text className="text-2xl text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{album.title}</Text>
          </View>
        </View>
      ) : null}
      {canWrite && !selected ? (
        <View className="flex-row px-4 pt-3">
          <Button testID="vault-album-add" title={t("vault.album.addPhotos")} variant="ghost" onPress={() => setAdding(true)} />
        </View>
      ) : null}
    </View>
  );

  const selCount = selected?.size ?? 0;

  return (
    <View className="flex-1 bg-background" testID={story ? "vault-album-story" : "vault-album-gallery"}>
      {header}
      <PhotoSections
        testID="vault-album-grid"
        spaceId={id}
        groups={groups}
        header={top}
        selected={selected ?? undefined}
        labelFor={(e) => t("vault.album.openPhoto", { name: photoDateLabel(e) })}
        onPress={onTile}
        onLongPress={onLong}
        empty={
          <AlbumEmpty
            testID="vault-album-empty"
            icon="images-outline"
            compact
            title={t("vault.album.emptyAlbum")}
            description={t("vault.album.emptyAlbumHint")}
          />
        }
      />

      {selected ? (
        <View testID="vault-album-selection-bar" className="border-t border-border bg-card px-3 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
          <View className="flex-row items-center justify-between px-1 pb-1">
            <Text className="text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }} accessibilityLiveRegion="polite">
              {t("vault.album.selected", { count: selCount })}
            </Text>
            <Pressable testID="vault-album-selection-cancel" accessibilityRole="button" onPress={() => setSelected(null)} hitSlop={10}>
              <Text className="text-[14px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.cancel")}</Text>
            </Pressable>
          </View>
          <View className="flex-row">
            {[
              { key: "remove", label: t("vault.album.removeFromAlbum"), icon: "trash-outline" as const, off: selCount === 0, destructive: true,
                onPress: () => {
                  const ids = [...(selected ?? [])];
                  run({ type: "remove", fileIds: ids }, () => { setSelected(null); toast(t("vault.album.removedToast", { count: ids.length })); });
                } },
              { key: "cover", label: t("vault.album.makeCover"), icon: "star-outline" as const, off: selCount !== 1, destructive: false,
                onPress: () => run({ type: "cover", fileId: [...(selected ?? [])][0]! }, () => setSelected(null)) },
            ].map((a) => (
              <Pressable
                key={a.key}
                testID={`vault-album-selection-${a.key}`}
                accessibilityRole="button"
                accessibilityLabel={a.label}
                accessibilityState={{ disabled: a.off }}
                disabled={a.off || mutate.isPending}
                onPress={a.onPress}
                className={"min-h-[52px] flex-1 items-center justify-center gap-1 " + (a.off ? "opacity-40" : "")}
              >
                <Icon name={a.icon} size={22} color={a.destructive ? tokens.destructive : tokens.foreground} />
                <Text className={"text-[12px] " + (a.destructive ? "text-destructive" : "text-foreground")} style={{ fontFamily: fonts.medium }} numberOfLines={1}>{a.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {canWrite ? (
        <>
          <ActionSheet
            visible={menu}
            onClose={() => setMenu(false)}
            actions={[
              { label: t("common.action.rename"), icon: "pencil-outline", onPress: () => setRenaming(true) },
              { label: t("vault.album.changeLayout"), icon: "grid-outline", onPress: () => setLayoutMenu(true) },
              { label: t("vault.album.deleteAlbum"), icon: "trash-outline", destructive: true, onPress: () => setConfirmDelete(true) },
            ]}
          />
          <ActionSheet
            visible={layoutMenu}
            onClose={() => setLayoutMenu(false)}
            actions={(["gallery", "story"] as VaultAlbumLayout[]).map((l) => ({
              label: t(LAYOUT_LABEL_KEY[l]),
              icon: l === album.layout ? ("checkmark" as const) : l === "gallery" ? ("grid-outline" as const) : ("book-outline" as const),
              onPress: () => { if (l !== album.layout) run({ type: "layout", layout: l }); },
            }))}
          />
          {renaming ? (
            <PromptDialog
              visible
              title={t("common.action.rename")}
              initialValue={album.title}
              placeholder={t("vault.album.titleLabel")}
              confirmLabel={t("common.save")}
              onCancel={() => setRenaming(false)}
              onSubmit={(title) => {
                setRenaming(false);
                const next = title.trim().slice(0, TITLE_MAX);
                if (next && next !== album.title) run({ type: "rename", title: next });
              }}
            />
          ) : null}
          <ConfirmDialog
            visible={confirmDelete}
            title={t("common.heading.areYouSure")}
            message={t("vault.album.deleteBody")}
            confirmLabel={t("vault.album.deleteAlbum")}
            destructive
            onCancel={() => setConfirmDelete(false)}
            onConfirm={() => {
              setConfirmDelete(false);
              remove.mutate(album.id, { onSuccess: () => router.back(), onError: (e) => toast(albumErrorMessage(e, t), "error") });
            }}
          />
          <AddVaultPhotosSheet
            visible={adding}
            spaceId={id}
            entries={index.data ?? []}
            exclude={inAlbum}
            busy={mutate.isPending}
            error={index.isError && !index.data}
            onRetry={() => void index.refetch()}
            onClose={() => setAdding(false)}
            onAdd={(ids) =>
              run({ type: "add", fileIds: ids }, () => {
                setAdding(false);
                toast(t("vault.album.addedToast", { count: ids.length }));
              })
            }
          />
        </>
      ) : null}
    </View>
  );
}
