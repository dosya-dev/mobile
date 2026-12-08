import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { PartialCreateError, type MusicList, type MusicListPatch } from "../api";
import { useMusicMutations } from "../hooks";
import { ALBUM_LIMITS, albumFieldsValid, releaseDateInvalid } from "../albumFields";

/**
 * Make a playlist (title and an optional description) or edit a playlist or
 * music album (an album also has artist, genre and release date). Saving goes
 * through the Music mutations, so every Music query refreshes.
 */
export function ListFormSheet({
  visible, mode, list, wsId, onClose, onSaved,
}: {
  visible: boolean;
  mode: "create-playlist" | "edit";
  list?: MusicList;
  wsId: string;
  onClose: () => void;
  onSaved?: (list: MusicList | null) => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const m = useMusicMutations(wsId);
  const editing = mode === "edit" && !!list;
  const isAlbum = editing && list?.kind === "album";
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [artist, setArtist] = useState("");
  const [genre, setGenre] = useState("");
  const [release, setRelease] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setTitle(editing ? list?.title ?? "" : "");
    setDescription(editing ? list?.description ?? "" : "");
    setArtist(list?.artist ?? "");
    setGenre(list?.genre ?? "");
    setRelease(list?.release_date ?? "");
    setBusy(false);
  }, [visible, editing, list]);

  const releaseBad = isAlbum && releaseDateInvalid(release);
  const canSave = (isAlbum ? albumFieldsValid({ title, artist, genre, release }) : title.trim() !== "" && title.trim().length <= ALBUM_LIMITS.title) && !busy;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      if (editing && list) {
        const patch: MusicListPatch = { title: title.trim(), description: description.trim() || null };
        if (isAlbum) {
          patch.artist = artist.trim() || null;
          patch.genre = genre.trim() || null;
          patch.release_date = release.trim() || null;
        }
        const saved = await m.update.mutateAsync({ id: list.id, patch });
        onSaved?.(saved);
      } else {
        const created = await m.create.mutateAsync({ kind: "playlist", title: title.trim(), ...(description.trim() ? { description: description.trim() } : {}) });
        onSaved?.(created);
      }
      onClose();
    } catch (e) {
      if (e instanceof PartialCreateError) {
        toast(t("music.status.createdWithoutAllSongs"), "error");
        onSaved?.(e.list);
        onClose();
      } else {
        toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
        setBusy(false);
      }
    }
  };

  const heading = !editing ? t("music.heading.newPlaylist") : isAlbum ? t("music.heading.editAlbum") : t("music.heading.editPlaylist");
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-background" edges={["top", "bottom"]}>
        <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View className="flex-row items-center gap-2 px-4 pt-2">
            <Pressable testID="list-form-cancel" accessibilityRole="button" onPress={onClose} className="min-h-[44px] justify-center pe-2">
              <Text className="text-foreground">{t("common.cancel")}</Text>
            </Pressable>
            <Text className="min-w-0 flex-1 text-center text-[18px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header" numberOfLines={1}>{heading}</Text>
            <Pressable testID="list-form-save" accessibilityRole="button" accessibilityState={{ disabled: !canSave }} disabled={!canSave} onPress={() => void save()} className="min-h-[44px] justify-center ps-2" style={{ opacity: canSave ? 1 : 0.5 }}>
              <Text style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{editing ? t("common.save") : t("common.action.create")}</Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 12 }}>
            <TextField testID="list-form-title" label={isAlbum ? t("music.label.albumTitle") : t("music.placeholder.playlistName")} value={title} onChangeText={setTitle} />
            {isAlbum ? (
              <>
                <TextField testID="list-form-artist" label={t("music.label.artist")} value={artist} onChangeText={setArtist} />
                <TextField testID="list-form-genre" label={t("music.label.genre")} value={genre} onChangeText={setGenre} />
                <TextField testID="list-form-release" label={t("music.label.releaseDate")} placeholder={t("music.placeholder.releaseDate")} value={release} onChangeText={setRelease} autoCapitalize="none" error={releaseBad ? t("music.error.useARealDate") : null} />
              </>
            ) : null}
            <TextField testID="list-form-description" label={t("music.label.description")} value={description} onChangeText={setDescription} />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
