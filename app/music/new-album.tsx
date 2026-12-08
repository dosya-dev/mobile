import { useEffect, useMemo, useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import { toast } from "@/ui/toast";
import { Icon } from "@/ui/Icon";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { queryClient } from "@/lib/queryClient";
import { startFromPicker } from "@/upload/startFromPicker";
import { pickDocuments, pickPhotos, type UploadDraft } from "@/upload/pickers";
import { useUploadStore } from "@/upload/store";
import { ApiError } from "@/api/errors";
import { addItems, errorCode, PartialCreateError, updateMusicList, type LibrarySong, type MusicAlbumType } from "@/music/api";
import { useMusicMutations, musicRootKey } from "@/music/hooks";
import { useMusicState, useMusicWorkspace } from "@/music/useMusicEnabled";
import { ALBUM_LIMITS, ALBUM_TYPES, albumFieldsValid, releaseDateInvalid } from "@/music/albumFields";
import { watchAlbumUploads, type AlbumSlot } from "@/music/albumUploads";
import { AddSongsSheet } from "@/music/components/AddSongsSheet";
import { MusicEmpty } from "@/music/components/MusicEmpty";
import { SegmentChips } from "@/music/components/SegmentChips";

/** A picked song: an audio file already in Files, or a phone file that uploads on Create. */
type Pick = { key: string; name: string; fileId?: string; draft?: UploadDraft };

const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma|aiff?|alac|mka)$/i;
const isAudio = (d: UploadDraft) => d.mime.startsWith("audio/") || AUDIO_EXT.test(d.name);
const baseName = (n: string) => n.replace(/\.[^.]+$/, "");

export default function NewAlbumScreen() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const state = useMusicState();
  const wsId = useMusicWorkspace();
  const m = useMusicMutations(wsId);
  const mounted = useRef(true);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [genre, setGenre] = useState("");
  const [release, setRelease] = useState("");
  const [type, setType] = useState<MusicAlbumType>("album");
  const [picks, setPicks] = useState<Pick[]>([]);
  const [cover, setCover] = useState<UploadDraft | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listId, setListId] = useState<string | null>(null);
  const coverStarted = useRef<string | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const uploads = useUploadStore((s) => s.items);

  const releaseBad = releaseDateInvalid(release);
  const canCreate = albumFieldsValid({ title, artist, genre, release }) && !busy && !!wsId;
  const typeSegments = useMemo(
    () => ALBUM_TYPES.map((k) => ({ key: k, label: t(({ album: "music.label.typeAlbum", ep: "music.label.typeEp", single: "music.label.typeSingle", live: "music.label.typeLive", mixtape: "music.label.typeMixtape", compilation: "music.label.typeCompilation" } as const)[k]) })),
    [t],
  );
  const openList = (id: string) => router.replace({ pathname: "/music/lists/[id]", params: { id } });

  const uploadFromPhone = async () => {
    const drafts = await pickDocuments();
    const audio = drafts.filter(isAudio);
    if (audio.length < drafts.length) toast(t("music.error.onlyAudioFiles"), "error");
    setPicks((cur) => [...cur, ...audio.map((d) => ({ key: d.id, name: baseName(d.name), draft: d }))]);
  };
  const pickCover = async () => {
    const [img] = await pickPhotos();
    if (img) setCover(img);
  };
  const fromFiles = (_ids: string[], songs: LibrarySong[]) => {
    setAdding(false);
    setPicks((cur) => [...cur, ...songs.filter((s) => !cur.some((p) => p.fileId === s.file_id)).map((s) => ({ key: s.file_id, fileId: s.file_id, name: s.title || baseName(s.name) }))]);
  };

  const create = async () => {
    if (!canCreate || !wsId) return;
    setBusy(true);
    const ws = wsId;
    try {
      let list: { id: string };
      if (listId) {
        list = { id: listId }; // a retry after a failed setup: the album already exists
      } else {
        try {
          list = await m.create.mutateAsync({
            kind: "album",
            title: title.trim(),
            artist: artist.trim() || null,
            genre: genre.trim() || null,
            album_type: type,
            release_date: release.trim() || null,
          });
        } catch (e) {
          if (!(e instanceof PartialCreateError)) throw e;
          list = e.list;
        }
        if (mounted.current) setListId(list.id);
      }
      const drafts = picks.flatMap((p) => (p.draft ? [p.draft] : []));
      try {
        if (cover || drafts.length > 0) {
          const folderId = await m.ensureHomeFolder.mutateAsync({ id: list.id });
          if (cover && !coverStarted.current) {
            await startFromPicker({ picker: async () => [cover], workspaceId: ws, folderId });
            coverStarted.current = cover.id;
          }
          if (drafts.length > 0) await startFromPicker({ picker: async () => drafts, workspaceId: ws, folderId });
        }
      } catch (e) {
        // The album exists. Keep the songs from Files (they need no upload), and let Create try the uploads again.
        const fileIds = picks.flatMap((p) => (p.fileId ? [p.fileId] : []));
        if (fileIds.length > 0) {
          try { await addItems(ws, list.id, fileIds); void queryClient.invalidateQueries({ queryKey: musicRootKey(ws) }); } catch { /* shown below */ }
        }
        if (mounted.current) {
          setPicks((cur) => cur.filter((p) => !p.fileId));
          toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
          setBusy(false);
        }
        return;
      }
      const slots: AlbumSlot[] = picks.map((p) => (p.draft ? { uploadId: p.draft.id } : { fileId: p.fileId }));
      const refresh = () => void queryClient.invalidateQueries({ queryKey: musicRootKey(ws) });
      watchAlbumUploads({
        slots,
        coverUploadId: coverStarted.current ?? cover?.id ?? null,
        add: async (ids) => { try { await addItems(ws, list.id, ids); } finally { refresh(); } },
        onCover: async (fileId) => {
          if (!fileId) { toast(t("music.status.coverUploadFailed"), "error"); return; }
          try {
            await updateMusicList(ws, list.id, { cover_file_id: fileId });
            refresh();
          } catch (e) {
            toast(e instanceof ApiError && errorCode(e) === "cover_not_image" ? t("music.error.onlyImagesAsCover") : t("music.status.coverUploadFailed"), "error");
          }
        },
        onFinished: ({ failedUploads, addFailed }) => {
          if (failedUploads > 0 || addFailed) toast(t("music.status.someUploadsFailed"), "error");
          if (mounted.current) openList(list.id);
        },
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
      if (mounted.current) setBusy(false);
    }
  };
  const closeForm = () => {
    if (listId) openList(listId);
    else router.back();
  };

  const progressOf = (p: Pick): string => {
    if (!p.draft) return "";
    if (!listId) return t("music.label.uploadsWhenCreated");
    const it = uploads.find((u) => u.id === p.draft?.id);
    if (!it) return "";
    if (it.status === "done") return t("common.done");
    if (it.status === "error") return it.error ?? t("common.error.somethingWentWrong");
    return `${Math.round(it.progress * 100)}%`;
  };

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["top", "bottom"]}>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View className="flex-row items-center gap-2 px-4 pt-2">
          <Pressable testID="new-album-cancel" accessibilityRole="button" onPress={closeForm} className="min-h-[44px] justify-center pe-2">
            <Text className="text-foreground">{listId ? t("common.close") : t("common.cancel")}</Text>
          </Pressable>
          <Text className="min-w-0 flex-1 text-center text-[18px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header" numberOfLines={1}>{t("music.heading.newAlbum")}</Text>
          <Pressable testID="new-album-create" accessibilityRole="button" accessibilityState={{ disabled: !canCreate }} disabled={!canCreate} onPress={() => void create()} className="min-h-[44px] justify-center ps-2" style={{ opacity: canCreate ? 1 : 0.5 }}>
            <Text style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.action.create")}</Text>
          </Pressable>
        </View>
        {state !== "on" || !wsId ? (
          <MusicEmpty testID="new-album-off" title={t("music.empty.musicIsNotAvailableInThisWorkspace")} />
        ) : (
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 12 }}>
            <Pressable testID="new-album-cover" accessibilityRole="button" accessibilityLabel={t("music.label.cover")} disabled={busy} onPress={() => void pickCover()} className="h-[120px] w-[120px] items-center justify-center self-center overflow-hidden rounded-xl bg-muted">
              {cover ? <Image source={{ uri: cover.uri }} style={{ width: 120, height: 120 }} /> : <Icon name="image" size={32} color={tokens.mutedForeground} />}
            </Pressable>
            <TextField testID="new-album-title" label={t("music.label.albumTitle")} value={title} onChangeText={setTitle} maxLength={ALBUM_LIMITS.title} />
            <TextField testID="new-album-artist" label={t("music.label.artist")} value={artist} onChangeText={setArtist} maxLength={ALBUM_LIMITS.artist} />
            <SegmentChips segments={typeSegments} active={type} onPick={setType} />
            <TextField testID="new-album-release" label={t("music.label.releaseDate")} placeholder={t("music.placeholder.releaseDate")} value={release} onChangeText={setRelease} autoCapitalize="none" error={releaseBad ? t("music.error.useARealDate") : null} />
            <TextField testID="new-album-genre" label={t("music.label.genre")} value={genre} onChangeText={setGenre} maxLength={ALBUM_LIMITS.genre} />

            {picks.length === 0 ? (
              <Text className="text-[14px] text-muted-foreground">{t("music.description.noSongsPickedYet")}</Text>
            ) : (
              picks.map((p, i) => (
                <View key={p.key} testID={`new-album-song-${i}`} className="min-h-[48px] flex-row items-center gap-3">
                  <Text className="w-6 text-[14px] text-muted-foreground">{i + 1}</Text>
                  <View className="min-w-0 flex-1">
                    <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{p.name}</Text>
                    {progressOf(p) ? <Text testID={`new-album-progress-${i}`} className="text-[13px] text-muted-foreground" numberOfLines={1}>{progressOf(p)}</Text> : null}
                  </View>
                  {!busy ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={t("music.accessibility.removeSongFromAlbum", { title: p.name })} onPress={() => setPicks((cur) => cur.filter((x) => x.key !== p.key))} hitSlop={8} className="h-11 w-11 items-center justify-center">
                      <Icon name="close" size={20} color={tokens.mutedForeground} />
                    </Pressable>
                  ) : null}
                </View>
              ))
            )}
            <View className="flex-row gap-3">
              <Pressable testID="new-album-upload" accessibilityRole="button" disabled={busy} onPress={() => void uploadFromPhone()} className="min-h-[44px] flex-1 items-center justify-center rounded-xl bg-muted" style={{ opacity: busy ? 0.5 : 1 }}>
                <Text className="text-foreground" style={{ fontFamily: fonts.medium }}>{t("music.action.uploadFromPhone")}</Text>
              </Pressable>
              <Pressable testID="new-album-pick" accessibilityRole="button" disabled={busy} onPress={() => setAdding(true)} className="min-h-[44px] flex-1 items-center justify-center rounded-xl bg-muted" style={{ opacity: busy ? 0.5 : 1 }}>
                <Text className="text-foreground" style={{ fontFamily: fonts.medium }}>{t("music.action.pickFromFiles")}</Text>
              </Pressable>
            </View>

            <View className="flex-row items-center justify-between pt-2">
              <Text className="text-[15px] text-foreground">{t("music.heading.whoCanListen")}</Text>
              <Text testID="new-album-audience" className="text-[15px] text-muted-foreground">{t("music.label.onlyYou")}</Text>
            </View>
          </ScrollView>
        )}
      </KeyboardAvoidingView>
      {wsId ? (
        <AddSongsSheet visible={adding} wsId={wsId} existingIds={new Set(picks.flatMap((p) => (p.fileId ? [p.fileId] : [])))} onClose={() => setAdding(false)} onAdd={fromFiles} />
      ) : null}
    </SafeAreaView>
  );
}
