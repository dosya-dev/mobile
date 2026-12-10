import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import { Button } from "@/ui/Button";
import { SheetHandle } from "@/ui/SheetHandle";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { EmptyState, ErrorState } from "@/ui/EmptyState";
import { useT } from "@/lib/i18n";
import { usePermissions } from "@/workspace/usePermissions";
import { canAddToAlbum } from "../api";
import { useAlbumMutations, useAlbums } from "../hooks";
import { coverSource } from "./AlbumCard";

const TITLE_MAX = 120;

/**
 * "Add to album" for one photo (the viewer) or a selection (Photos): the
 * albums the caller may add to, and a New album row that names one and puts
 * the photos straight in. The photos stay where they are; an album only
 * points at them.
 */
export function AddToAlbumSheet({ visible, wsId, fileIds, onClose, onAdded }: {
  visible: boolean;
  wsId: string | null;
  fileIds: string[];
  onClose: () => void;
  onAdded?: () => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const pad = useSheetBottomPad();
  const albums = useAlbums(visible ? wsId : null);
  const m = useAlbumMutations(wsId);
  const [naming, setNaming] = useState(false);
  const [title, setTitle] = useState("");
  const busy = m.add.isPending || m.create.isPending;
  // An album is a folder: no New album for a role that may not create folders.
  const canCreate = usePermissions().can("create_folders");
  const targets = (albums.data ?? []).filter((a) => canAddToAlbum(a.access));
  // Nothing to add to yet (and not naming a new one): the empty-state picture
  // with New album as the next step. A failed read says so instead.
  const failed = albums.isError && !naming;
  const empty = !albums.isLoading && !albums.isError && targets.length === 0 && !naming;

  const close = () => {
    setNaming(false);
    setTitle("");
    onClose();
  };
  const done = (albumTitle: string) => {
    toast(t("album.status.addedToTitle", { title: albumTitle }));
    onAdded?.();
    close();
  };
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");

  const addTo = (albumId: string, albumTitle: string) => {
    if (busy || fileIds.length === 0) return;
    m.add.mutate({ albumId, fileIds }, { onSuccess: () => done(albumTitle), onError: fail });
  };
  const create = () => {
    const name = title.trim();
    if (!name || busy) return;
    m.create.mutate({ title: name, fileIds }, { onSuccess: () => done(name), onError: fail });
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1 justify-end bg-black/40">
        <Pressable className="absolute inset-0" onPress={close} accessibilityRole="button" accessibilityLabel={t("common.close")} testID="add-to-album-backdrop" />
        <View testID="add-to-album-sheet" className="rounded-t-[22px] bg-card px-2" style={{ paddingBottom: pad }} accessibilityViewIsModal onAccessibilityEscape={close}>
          <SheetHandle onDismiss={close} className="px-3 pt-2.5">
            <Text className="pb-2 pt-1 text-lg text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">
              {t("album.action.addToAlbum")}
            </Text>
          </SheetHandle>
          {failed ? (
            <View className="px-3"><ErrorState
              testID="add-to-album-error"
              compact
              inset={false}
              cards="photos"
              title={t("album.error.weCouldntLoadYourAlbums")}
              onRetry={() => void albums.refetch()}
            /></View>
          ) : empty ? (
            <View className="px-3"><EmptyState
              testID="add-to-album-empty"
              compact
              inset={false}
              icon="images-outline"
              cards="photos"
              title={t("album.empty.noAlbumsYet")}
              body={canCreate
                ? t("album.description.makeYourFirstOneAndThePhotosGoStraightIn", { count: fileIds.length })
                : t("album.description.thereIsNoAlbumYouCanAddToYet")}
              primary={canCreate ? { label: t("album.label.newAlbum"), onPress: () => setNaming(true), testID: "add-to-album-new" } : undefined}
              secondary={{ label: t("album.action.notNow"), onPress: close }}
            /></View>
          ) : (
          <ScrollView className="max-h-96" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {!canCreate ? null : naming ? (
              <View className="gap-3 px-3 pb-3">
                <TextField
                  testID="add-to-album-title"
                  value={title}
                  onChangeText={setTitle}
                  placeholder={t("album.placeholder.albumName")}
                  accessibilityLabel={t("album.placeholder.albumName")}
                  autoCapitalize="sentences"
                  maxLength={TITLE_MAX}
                  returnKeyType="done"
                  onSubmitEditing={create}
                />
                <Button testID="add-to-album-create" title={t("common.action.create")} onPress={create} loading={m.create.isPending} disabled={!title.trim()} />
              </View>
            ) : (
              <Pressable testID="add-to-album-new" accessibilityRole="button" onPress={() => setNaming(true)} className="min-h-[56px] flex-row items-center gap-3 px-3 py-2">
                <View className="h-11 w-11 items-center justify-center rounded-xl border border-dashed border-border">
                  <Icon name="add" size={22} color={tokens.foreground} />
                </View>
                <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }}>{t("album.label.newAlbum")}</Text>
              </Pressable>
            )}
            {albums.isLoading ? <ActivityIndicator className="py-4" /> : null}
            {targets.map((a) => (
              <Pressable
                key={a.id}
                testID={`add-to-album-${a.id}`}
                accessibilityRole="button"
                accessibilityLabel={`${a.title}, ${t("album.label.countPhotos", { count: a.count })}`}
                disabled={busy}
                onPress={() => addTo(a.id, a.title)}
                className="min-h-[56px] flex-row items-center gap-3 px-3 py-2"
              >
                <View className="h-11 w-11 overflow-hidden rounded-xl bg-muted">
                  {a.cover ? (
                    <ExpoImage source={coverSource(a.cover.file_id)} style={{ width: "100%", height: "100%" }} contentFit="cover" cachePolicy="disk" />
                  ) : (
                    <View className="flex-1 items-center justify-center"><Icon name="images-outline" size={20} color={tokens.mutedForeground} /></View>
                  )}
                </View>
                <View className="min-w-0 flex-1">
                  <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{a.title}</Text>
                  <Text className="text-xs text-muted-foreground">{t("album.label.countPhotos", { count: a.count })}</Text>
                </View>
                {m.add.isPending && m.add.variables?.albumId === a.id ? <ActivityIndicator /> : null}
              </Pressable>
            ))}
          </ScrollView>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
