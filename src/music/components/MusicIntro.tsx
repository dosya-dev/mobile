import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, FlatList, Platform, Pressable, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/api";
import { Icon, type IconName } from "@/ui/Icon";
import { IconButton } from "@/ui/IconButton";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { layoutIsRtl } from "@/lib/direction";
import { pageFromOffset } from "@/viewer/pagerIndex";
import { startFromPicker } from "@/upload/startFromPicker";
import { pickDocuments, type UploadDraft } from "@/upload/pickers";
import { usePermissions } from "@/workspace/usePermissions";
import { OnboardingHeading, PrimaryPill } from "@/vault/ui/onboarding/OnboardingFrame";
import { watchAlbumUploads } from "@/music/albumUploads";
import { musicRootKey, useMusicHome } from "@/music/hooks";

/** What the Music indexer reads (AUDIO_EXTS in the API's preview formats; oga is Ogg under another name). */
export const MUSIC_FORMATS = ["MP3", "M4A", "AAC", "FLAC", "WAV", "OGG", "Opus", "AIFF", "WMA", "MKA"] as const;
/** The system picker's filter. Some phones file a song under a generic type, so the extension check below still runs. */
export const MUSIC_PICKER_TYPES = ["audio/*"];
/** The top-level folder Add songs uploads into: one fixed name in every language, so a workspace never gets one per language. */
export const MUSIC_FOLDER_NAME = "Music";
/** After an upload, how long the library is re-read while the new songs are indexed, and how often. */
export const READ_WINDOW_MS = 60_000;
export const READ_POLL_MS = 4_000;

const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma|aiff?|mka)$/i;
const isSong = (d: UploadDraft) => d.mime.startsWith("audio/") || AUDIO_EXT.test(d.name);

const SLIDES = ["library", "tags", "anywhere"] as const;
type Slide = (typeof SLIDES)[number];
type Phase = "idle" | "uploading" | "reading";

/** The id of the top-level "Music" folder, made if missing (POST /api/folders finds one of that name first). Null when it could not be made. */
export async function ensureMusicFolder(ws: string): Promise<string | null> {
  try {
    const res = await apiRequest<{ ok: boolean; folder?: { id: string } }>("/api/folders", { method: "POST", body: { workspace_id: ws, parent_id: null, name: MUSIC_FOLDER_NAME } });
    return res.ok && res.folder?.id ? res.folder.id : null;
  } catch {
    return null;
  }
}

/**
 * Music's intro, the phone Vault intro's sibling (src/vault/ui/onboarding/VaultIntro.tsx): three slides,
 * swiped or stepped through with Next. The first says what Music does (with the "already in Files" line and
 * the formats), the second how albums and artists come from the tags, the third where the songs play (the
 * car with CarPlay, offline on this phone). The last slide ends on Listen now, with Add songs beside it for
 * a member who may upload.
 *
 * app/music shows it until Listen now (or Skip) is pressed once in this workspace on this phone
 * (src/music/introSeen.ts), whatever the library holds; the close button leaves Music without counting.
 * Add songs picks audio from the phone into a top-level "Music" folder when the member may make folders
 * (else their own folder or the top level), then the library is re-read every few seconds for a minute
 * ("We're reading your songs…"). Each slide fills the screen: the picture scales with its height and the
 * buttons sit on the bottom safe area.
 */
export function MusicIntro(props: { wsId: string; onListenNow: () => void; onClose: () => void; onOpenFiles: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { tokens } = useColorTheme();
  const { width, height } = useWindowDimensions();
  const { can, rootFolderId } = usePermissions();
  const home = useMusicHome(props.wsId);
  const artHeight = Math.round(Math.min(330, Math.max(200, height * 0.36)));
  const pager = useRef<FlatList<Slide>>(null);
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const last = index === SLIDES.length - 1;
  const canUpload = can("upload_files");
  const songs = home.data?.counts?.songs ?? 0;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (phase !== "reading") return;
    if (songs > 0) { setPhase("idle"); return; }
    const poll = setInterval(() => { void qc.invalidateQueries({ queryKey: musicRootKey(props.wsId) }); }, READ_POLL_MS);
    const stop = setTimeout(() => setPhase("idle"), READ_WINDOW_MS);
    return () => { clearInterval(poll); clearTimeout(stop); };
  }, [phase, songs, qc, props.wsId]);

  const goTo = (next: number) => {
    setIndex(next);
    pager.current?.scrollToIndex({ index: next, animated: true });
  };

  const addSongs = async () => {
    const drafts = await pickDocuments(MUSIC_PICKER_TYPES);
    const audio = drafts.filter(isSong);
    if (audio.length < drafts.length) toast(t("music.error.skippedFilesThatAreNotSongs"), "error");
    if (audio.length === 0) return;
    setPhase("uploading");
    const ws = props.wsId;
    const folderId = (can("create_folders") ? await ensureMusicFolder(ws) : null) ?? rootFolderId ?? null;
    try {
      await startFromPicker({ picker: async () => audio, workspaceId: ws, folderId });
    } catch {
      if (alive.current) setPhase("idle");
      toast(t("common.error.somethingWentWrong"), "error");
      return;
    }
    watchAlbumUploads({
      slots: audio.map((d) => ({ uploadId: d.id })),
      add: async () => undefined,
      onFinished: ({ failedUploads }) => {
        void qc.invalidateQueries({ queryKey: musicRootKey(ws) });
        if (alive.current) setPhase(failedUploads < audio.length ? "reading" : "idle");
      },
    });
  };

  const copy: Record<Slide, { title: string; body: string }> = {
    library: { title: t("music.heading.allYourMusicInOnePlace"), body: t("music.description.weFindTheSongsYouKeepInDosya") },
    tags: { title: t("music.heading.albumsAndArtistsFromYourTags"), body: t("music.description.noSortingByHand") },
    anywhere: { title: t("music.heading.playAnywhere"), body: t("music.description.playAnywhereMobile") },
  };

  return (
    <SafeAreaView testID="music-intro" className="flex-1 bg-background" edges={["top", "bottom", "left", "right"]}>
      <View className="h-11 flex-row items-center justify-between px-3">
        <IconButton
          testID="music-intro-close"
          accessibilityLabel={t("common.close")}
          onPress={props.onClose}
          className="h-11 w-11 items-center justify-center"
          icon="close"
          size={22}
          color={tokens.foreground}
          hitSlop={0}
        />
        {last ? <View className="h-11 w-11" /> : (
          <Pressable testID="music-intro-skip" accessibilityRole="button" onPress={props.onListenNow} className="h-11 min-w-11 items-center justify-center px-3">
            <Text className="text-base text-muted-foreground" style={{ fontFamily: fonts.medium }}>{t("vault.action.skip")}</Text>
          </Pressable>
        )}
      </View>

      <View className="flex-1">
        <FlatList
          testID="music-intro-pager"
          ref={pager}
          data={SLIDES}
          keyExtractor={(s) => s}
          horizontal
          pagingEnabled
          bounces={false}
          showsHorizontalScrollIndicator={false}
          getItemLayout={(_d, i) => ({ length: width, offset: width * i, index: i })}
          onMomentumScrollEnd={(e) =>
            setIndex(
              pageFromOffset(
                // rtl-ok: pager offset (pageFromOffset converts it for RTL)
                e.nativeEvent.contentOffset.x,
                width,
                SLIDES.length,
                { rtl: layoutIsRtl(), platform: Platform.OS === "android" ? "android" : "ios" },
              ),
            )
          }
          renderItem={({ item }) => (
            <View style={{ width }} className="flex-1 pt-2" testID={`music-intro-slide-${item}`}>
              {item === "library" ? <LibraryArt height={artHeight} /> : item === "tags" ? <TagsArt height={artHeight} /> : <AnywhereArt height={artHeight} />}
              <View className="mt-11 gap-3 px-7">
                <OnboardingHeading title={copy[item].title} body={copy[item].body} />
                {item === "library" ? (
                  <>
                    <Text className="text-sm text-muted-foreground">
                      {t("music.description.alreadyHaveSongsInFiles")}{" "}
                      <Text testID="music-intro-open-files" accessibilityRole="link" onPress={props.onOpenFiles} className="text-sm underline" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>
                        {t("music.action.openFiles")}
                      </Text>
                    </Text>
                    <Text testID="music-intro-formats" className="text-xs text-muted-foreground">{t("music.label.supportedFormats", { formats: MUSIC_FORMATS.join(", ") })}</Text>
                  </>
                ) : null}
              </View>
            </View>
          )}
        />
        <Dots top={8 + artHeight + 18} index={index} count={SLIDES.length} label={t("vault.accessibility.slideIndexOfCount", { index: index + 1, count: SLIDES.length })} />
      </View>

      <View className="gap-1.5 px-5 pb-2 pt-3">
        {phase !== "idle" ? (
          <View testID="music-intro-status" accessibilityLiveRegion="polite" className="flex-row items-center justify-center gap-2 pb-1">
            <ActivityIndicator size="small" color={tokens.mutedForeground} />
            <Text className="text-sm text-muted-foreground" style={{ fontFamily: fonts.medium }}>
              {phase === "uploading" ? t("music.status.uploadingYourSongs") : t("music.status.readingYourSongs")}
            </Text>
          </View>
        ) : null}
        {last ? (
          <>
            <PrimaryPill title={t("music.label.listenNow")} onPress={props.onListenNow} testID="music-intro-listen" />
            {canUpload ? (
              <Pressable
                testID="music-intro-add-songs"
                accessibilityRole="button"
                accessibilityState={{ disabled: phase === "uploading", busy: phase === "uploading" }}
                disabled={phase === "uploading"}
                onPress={() => void addSongs()}
                className="h-[54px] flex-row items-center justify-center gap-2 rounded-full border border-border"
              >
                <Icon name="cloud-upload-outline" size={20} color={tokens.foreground} />
                <Text className="text-base text-foreground" style={{ fontFamily: fonts.medium }}>{t("music.action.addSongs")}</Text>
              </Pressable>
            ) : null}
          </>
        ) : (
          <PrimaryPill title={t("vault.action.next")} onPress={() => goTo(index + 1)} testID="music-intro-next" />
        )}
      </View>
    </SafeAreaView>
  );
}

function Dots(props: { top: number; index: number; count: number; label: string }) {
  return (
    <View
      testID="music-intro-dots"
      accessible
      accessibilityLabel={props.label}
      className="absolute inset-x-0 flex-row justify-center gap-1.5"
      style={{ top: props.top }}
      pointerEvents="none"
    >
      {Array.from({ length: props.count }, (_, i) => (
        <View key={i} className={"h-2 rounded-full " + (i === props.index ? "w-[22px] bg-primary" : "w-2 bg-border")} />
      ))}
    </View>
  );
}

// The pictures are decoration: the slide's heading and text carry the meaning, so each panel is hidden from
// screen readers. Drawn from views and icons, so they follow the theme and the layout direction.
function Panel(props: { height: number; testID: string; children: ReactNode }) {
  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="mx-5 overflow-hidden rounded-[28px] border border-border bg-card"
      style={{ height: props.height }}
    >
      {props.children}
    </View>
  );
}

function Lines() {
  return (
    <View className="gap-1.5">
      <View className="h-1.5 w-full rounded-full bg-border" />
      <View className="h-1.5 w-3/5 rounded-full bg-border" />
    </View>
  );
}

function SongChip(props: { icon: IconName; rotate: string; style: object }) {
  const { tokens } = useColorTheme();
  return (
    <View className="absolute w-[124px] gap-2.5 rounded-2xl border border-border bg-background p-3" style={[props.style, { transform: [{ rotate: props.rotate }] }]}>
      <View className="h-9 w-9 items-center justify-center rounded-[10px] bg-card">
        <Icon name={props.icon} size={20} color={tokens.mutedForeground} />
      </View>
      <Lines />
    </View>
  );
}

/** Slide 1: songs and albums gathered around Music's note. */
function LibraryArt(props: { height: number }) {
  const t = useT();
  const { tokens } = useColorTheme();
  return (
    <Panel height={props.height} testID="music-intro-art-library">
      <SongChip icon="albums-outline" rotate="-9deg" style={{ start: 30, top: props.height * 0.2 }} />
      <SongChip icon="musical-note" rotate="8deg" style={{ end: 26, top: props.height * 0.16 }} />
      <View className="absolute inset-0 items-center justify-center" style={{ paddingTop: props.height * 0.1 }}>
        <View
          className="h-[148px] w-[148px] items-center justify-center rounded-[36px] bg-primary"
          style={{ shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 16, shadowOffset: { width: 0, height: 12 }, elevation: 8 }}
        >
          <View className="absolute inset-2 rounded-[29px] border border-primary-foreground/20" />
          <Icon name="musical-notes" size={56} color={tokens.primaryForeground} />
        </View>
      </View>
      <View className="absolute inset-x-0 bottom-5 items-center">
        <View className="h-8 flex-row items-center gap-1.5 rounded-full border border-border bg-background px-3">
          <Icon name="musical-notes-outline" size={14} color={tokens.brandText} />
          <Text className="text-xs" style={{ color: tokens.brandText, fontFamily: fonts.medium }}>{t("music.label.builtFromYourFiles")}</Text>
        </View>
      </View>
    </Panel>
  );
}

/** Slide 2: one song file becomes a place on an album. */
function TagsArt(props: { height: number }) {
  const { tokens } = useColorTheme();
  const card = Math.min(176, props.height - 80);
  return (
    <Panel height={props.height} testID="music-intro-art-tags">
      <View className="flex-1 flex-row items-center justify-between px-[18px]">
        <View className="w-[112px] gap-3 rounded-2xl border border-border bg-background p-3">
          <View className="h-10 w-10 items-center justify-center rounded-[10px] bg-card">
            <Icon name="musical-note" size={22} color={tokens.mutedForeground} />
          </View>
          <Lines />
        </View>
        <View className="items-center gap-2">
          <View className="h-11 w-11 items-center justify-center rounded-full bg-primary">
            <Icon name="albums" size={18} color={tokens.primaryForeground} />
          </View>
          <Icon name="arrow-forward-outline" size={20} color={tokens.mutedForeground} />
        </View>
        <View className="w-[124px] gap-2 rounded-2xl border border-border bg-background p-2.5">
          <View className="w-full items-center justify-center rounded-xl bg-primary" style={{ height: Math.max(72, card - 60) }}>
            <Icon name="albums-outline" size={30} color={tokens.primaryForeground} />
          </View>
          <Lines />
        </View>
      </View>
    </Panel>
  );
}

/** Slide 3: the same songs on this phone, in the car and offline. */
function AnywhereArt(props: { height: number }) {
  const { tokens } = useColorTheme();
  const tile = (icon: IconName, key: string) => (
    <View key={key} className="w-[30%] items-center gap-3 rounded-2xl border border-border bg-background py-5">
      <View className="h-11 w-11 items-center justify-center rounded-[12px] bg-card">
        <Icon name={icon} size={22} color={tokens.mutedForeground} />
      </View>
      <View className="h-1.5 w-1/2 rounded-full bg-border" />
    </View>
  );
  return (
    <Panel height={props.height} testID="music-intro-art-anywhere">
      <View className="flex-1 flex-row items-center justify-around px-4">
        {tile("phone-portrait-outline", "phone")}
        {tile("car-outline", "car")}
        {tile("download-outline", "offline")}
      </View>
    </Panel>
  );
}

/** What every Music tab shows instead of its own empty state while the library has no songs. */
export function MusicEmptyLibrary(props: { onGetStarted: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  return (
    <View testID="music-empty-library" className="flex-1 items-center justify-center gap-3 px-8 py-12">
      <Icon name="musical-notes" size={36} color={tokens.mutedForeground} />
      <Text className="text-center text-[17px] text-foreground" style={{ fontFamily: fonts.medium }}>{t("music.empty.noSongsYet")}</Text>
      <Text className="text-center text-[14px] text-muted-foreground">{t("music.description.addSongsToGetStarted")}</Text>
      <Pressable testID="music-get-started" accessibilityRole="button" onPress={props.onGetStarted} className="min-h-[44px] justify-center rounded-full bg-primary px-5">
        <Text className="text-primary-foreground" style={{ fontFamily: fonts.medium }}>{t("music.action.getStarted")}</Text>
      </Pressable>
    </View>
  );
}

/** Listen now's answer says the library has no songs (a missing count is not "none"). */
export function libraryIsEmpty(home: { counts?: { songs?: number } } | undefined): boolean {
  return typeof home?.counts?.songs === "number" && home.counts.songs === 0;
}
