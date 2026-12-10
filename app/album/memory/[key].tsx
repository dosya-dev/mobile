// /album/memory/[key]: one memory as a full-screen story, opened from a card
// in the Memories strip on Album > Photos. Each photo shows for 5 s with one
// progress bar per photo, then the next; the last photo stays until the story
// is closed. A tap on the start third steps back and on the end third steps
// forward: the thirds are read from the touch, and which one is "start" flips
// with the layout direction (layoutIsRtl, I18nManager's isRTL). The bars fill
// from the start edge (a row, mirrored by the native layout in RTL). A long
// press holds the story paused until the finger lifts; the pause button
// pauses until pressed again. With reduced motion nothing advances on its own:
// the person steps through. A screen reader gets the photo as an adjustable
// element (swipe up / down for next / previous, "Photo 2 of 7" as its value).
//
// The ⋯ button opens the same four actions as the web story in an action
// sheet, and the story is paused while it is open: Save as album (a private
// Story album, with Open on the toast), Hide this memory (Undo on the toast),
// Don't show this photo in Memories (the story drops it and keeps going), and
// Don't show memories from this day (the current photo's month-day, Undo).
//
// A write never re-reads this story's items (useMemoryWrites leaves the
// 'items' key alone): a hide can drop the card under its minimum, and the
// items read would then answer 404 and flip the story to its error. The
// story drops what was hidden itself. The day is fixed when the story opens
// and the items are not re-read on reconnect, so midnight or a flaky network
// never swaps the photos for the error. Videos show their poster with a small
// corner badge and step on like photos. Mirrors web's components/album/memories/memory-story.tsx.
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Pressable, View, type AccessibilityActionEvent } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Image as ExpoImage } from "expo-image";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { ActionSheet } from "@/ui/ActionSheet";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { IconButton } from "@/ui/IconButton";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useT } from "@/lib/i18n";
import { useLayoutRtl } from "@/lib/direction";
import { getAccessToken } from "@/auth/authStore";
import { fileThumbUrl } from "@/files/fileUrl";
import { fileKind } from "@/files/format";
import type { LibraryItem } from "@/library/api";
import { localDateParam, type MemoryCard } from "@/album/api";
import { memoriesKey, useAlbumMutations, useMemoryItems, useMemoryWrites } from "@/album/hooks";
import { useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { coverSource } from "@/album/components/AlbumCard";
import { memoryTitle } from "@/album/memories/memoryTitle";

/** How long one photo shows before the story moves on. */
export const MEMORY_PHOTO_MS = 5000;
/** A press held this long pauses the story until the finger lifts. */
const HOLD_MS = 250;

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * "MM-DD" of a photo's day: the camera's own digits for a wall-clock date,
 * this phone's day for a real instant (the server reads it the same way).
 */
export function monthDayOf(item: LibraryItem): string {
  const d = new Date(item.taken_at * 1000);
  const wall = (item as { taken_is_wall_clock?: unknown }).taken_is_wall_clock;
  return wall === true || wall === 1
    ? `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
    : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Whether the system asks for reduced motion, kept current. Starts off until the answer arrives. */
function useReduceMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => { if (live) setOn(!!v); })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", (v: boolean) => setOn(!!v));
    return () => { live = false; sub?.remove(); };
  }, []);
  return on;
}

function photoSource(fileId: string) {
  const token = getAccessToken();
  return { uri: fileThumbUrl(fileId, 1600), headers: token ? { Authorization: `Bearer ${token}` } : undefined };
}

export default function MemoryStoryScreen() {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const rtl = useLayoutRtl();
  const reduced = useReduceMotion();
  const { key: rawKey } = useLocalSearchParams<{ key: string }>();
  const key = typeof rawKey === "string" ? rawKey : "";
  const { wsId } = useAlbumWorkspace();
  // The day is fixed when the story opens: past midnight it keeps reading the
  // same card instead of asking the new day for it (404).
  const [date] = useState(() => localDateParam());
  const query = useMemoryItems(wsId, key, date);
  const writes = useMemoryWrites(wsId);
  const albums = useAlbumMutations(wsId);

  // The strip's card names the story at once; the items answer carries it too.
  const cached = qc.getQueryData<{ cards: MemoryCard[] }>(memoriesKey(wsId, date))?.cards.find((c) => c.key === key);
  const card = query.data?.card ?? cached;
  const title = card ? memoryTitle(card, t) : t("album.memories.title");

  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const stageWidth = useRef(0);

  const items = (query.data?.items ?? []).filter((f) => !removed.has(f.id));
  const at = Math.min(index, Math.max(items.length - 1, 0));
  const current = items[at] as LibraryItem | undefined;
  const isLast = at >= items.length - 1;
  const halted = paused || held || menuOpen;

  const close = useCallback(() => {
    if (router.canGoBack?.() === false) router.replace("/album");
    else router.back();
  }, [router]);

  const go = useCallback((step: 1 | -1) => {
    setIndex((i) => {
      const from = Math.min(i, Math.max(items.length - 1, 0));
      const n = from + step;
      return n < 0 || n >= items.length ? from : n;
    });
  }, [items.length]);

  // The 5 s timer and the current bar. A pause keeps what is left of the
  // photo's time. Keyed by the photo, not the position: after a hide, a new
  // photo can take the same index and must get its full 5 s (with its bar).
  const currentId = current?.id ?? "";
  const left = useRef<{ id: string; ms: number }>({ id: "", ms: MEMORY_PHOTO_MS });
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!currentId) return;
    if (left.current.id !== currentId) {
      left.current = { id: currentId, ms: MEMORY_PHOTO_MS };
      progress.setValue(0);
    }
    if (reduced || isLast) {
      progress.setValue(1);
      return;
    }
    if (halted) return;
    const started = Date.now();
    const anim = Animated.timing(progress, { toValue: 1, duration: left.current.ms, easing: Easing.linear, useNativeDriver: false });
    anim.start();
    const timer = setTimeout(() => go(1), left.current.ms);
    return () => {
      clearTimeout(timer);
      anim.stop();
      if (left.current.id === currentId) left.current.ms = Math.max(0, left.current.ms - (Date.now() - started));
    };
  }, [reduced, halted, currentId, isLast, go, progress]);

  const onTap = (x: number) => {
    const w = stageWidth.current;
    if (!w) return;
    // Thirds of the screen as the finger sees them; layoutIsRtl decides which way each one steps.
    const third = x < w / 3 ? "first" : x > (2 * w) / 3 ? "last" : null;
    if (!third) return;
    const forward = (third === "last") !== rtl;
    go(forward ? 1 : -1);
  };

  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === "increment") go(1);
    else if (e.nativeEvent.actionName === "decrement") go(-1);
  };

  const fail = () => toast(t("common.error.somethingWentWrong"), "error");

  const saveAsAlbum = async () => {
    try {
      const album = await albums.create.mutateAsync({ title, layout: "story", fileIds: items.map((f) => f.id) });
      toast(t("album.memories.saved"), "success", {
        label: t("album.memories.openAlbum"),
        onPress: () => router.push({ pathname: "/album/[id]", params: { id: album.id } }),
      });
    } catch {
      fail();
    }
  };

  const hideKey = async (memoryKey: string, message: string) => {
    try {
      await writes.dismiss.mutateAsync(memoryKey);
    } catch {
      fail();
      return;
    }
    close();
    toast(message, "success", {
      label: t("album.memories.undo"),
      onPress: () => { writes.undismiss.mutateAsync(memoryKey).catch(fail); },
    });
  };

  const hidePhoto = async () => {
    if (!current) return;
    const id = current.id;
    try {
      await writes.hideFiles.mutateAsync([id]);
    } catch {
      fail();
      return;
    }
    toast(t("album.memories.photoHiddenToast"));
    if (items.length <= 1) {
      close();
      return;
    }
    setRemoved((s) => new Set(s).add(id));
  };

  let stage;
  if (query.isPending) {
    stage = <ActivityIndicator testID="memory-loading" color="#ffffff" accessibilityLabel={t("common.status.loading")} />;
  } else if (!query.data) {
    // The error stage only without photos: a failed re-read keeps the list.
    // White on the story's black, so the shared EmptyState (theme colours) is not used here.
    stage = (
      <View testID="memory-error" className="items-center gap-3 px-8">
        <Text className="text-center text-sm text-white" style={{ fontFamily: fonts.medium }}>{t("album.memories.error")}</Text>
        <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void query.refetch()} />
      </View>
    );
  } else if (!current) {
    // Read fine, but nothing left to show (every photo hidden, moved or deleted): not an error.
    stage = (
      <View testID="memory-empty" className="items-center gap-2 px-8">
        <Text accessibilityRole="header" className="text-center text-lg text-white" style={{ fontFamily: fonts.bold }}>{t("album.memories.noPhotosTitle")}</Text>
        <Text className="text-center text-sm leading-5 text-white/70">{t("album.memories.noPhotosBody")}</Text>
        <View className="mt-2">
          <Button testID="memory-empty-close" title={t("common.close")} variant="ghost" onPress={close} />
        </View>
      </View>
    );
  } else {
    const isVideo = fileKind(current.mime_type, current.extension) === "video";
    stage = (
      <Pressable
        testID="memory-stage"
        className="flex-1 self-stretch"
        onLayout={(e) => { stageWidth.current = e.nativeEvent.layout.width; }}
        // rtl-ok: pointer coordinates (the thirds are physical; onTap flips them with layoutIsRtl)
        onPress={(e) => onTap(e.nativeEvent.locationX)}
        onLongPress={() => setHeld(true)}
        onPressOut={() => setHeld(false)}
        delayLongPress={HOLD_MS}
        accessible
        accessibilityRole="adjustable"
        accessibilityValue={{ text: t("album.memories.photoOf", { current: at + 1, total: items.length }) }}
        accessibilityActions={[
          { name: "increment", label: t("album.memories.next") },
          { name: "decrement", label: t("album.memories.previous") },
        ]}
        onAccessibilityAction={onAccessibilityAction}
      >
        <ExpoImage
          testID="memory-photo"
          source={photoSource(current.id)}
          placeholder={coverSource(current.id)}
          style={{ flex: 1 }}
          contentFit="contain"
          recyclingKey={current.id}
          transition={reduced ? 0 : 150}
        />
        {isVideo ? (
          <View testID="memory-video-badge" pointerEvents="none" className="absolute end-3 top-3 rounded-full bg-black/50 p-1.5">
            <Icon name="videocam" size={14} color="#ffffff" />
          </View>
        ) : null}
      </Pressable>
    );
  }

  const menu = [
    { label: t("album.memories.saveAsAlbum"), icon: "albums-outline" as const, onPress: () => void saveAsAlbum(), off: items.length === 0 },
    { label: t("album.memories.hideMemory"), icon: "eye-off-outline" as const, onPress: () => void hideKey(key, t("album.memories.hiddenToast")), off: false },
    { label: t("album.memories.hidePhoto"), icon: "image-outline" as const, onPress: () => void hidePhoto(), off: !current },
    {
      label: t("album.memories.hideDay"),
      icon: "calendar-outline" as const,
      onPress: () => { if (current) void hideKey(`day:${monthDayOf(current)}`, t("album.memories.dayHiddenToast")); },
      off: !current,
    },
  ].filter((m) => !m.off);

  return (
    <SafeAreaView testID="memory-story" className="flex-1 bg-black" edges={["top", "bottom"]}>
      <Stack.Screen options={{ headerShown: false, animation: reduced ? "none" : "fade" }} />
      <View className="gap-3 px-4 pb-2 pt-2">
        <View className="flex-row gap-1" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {items.map((f, i) => (
            <View key={f.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/30">
              {i < at ? (
                <View className="h-full w-full bg-white" />
              ) : i === at ? (
                <Animated.View
                  testID="memory-progress-current"
                  className="h-full bg-white"
                  style={{ width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }}
                />
              ) : null}
            </View>
          ))}
        </View>
        <View className="flex-row items-center gap-2">
          <Text accessibilityRole="header" className="min-w-0 flex-1 text-[15px] text-white" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
          <IconButton
            testID="memory-pause"
            accessibilityLabel={halted ? t("album.memories.play") : t("album.memories.pause")}
            accessibilityState={{ selected: paused }}
            icon={halted ? "play" : "pause"}
            color="#ffffff"
            onPress={() => setPaused((p) => !p)}
            className="p-1.5"
          />
          <IconButton
            testID="memory-more"
            accessibilityLabel={t("album.memories.more")}
            icon="ellipsis-horizontal"
            color="#ffffff"
            onPress={() => setMenuOpen(true)}
            className="p-1.5"
          />
          <IconButton testID="memory-close" accessibilityLabel={t("common.close")} icon="close" color="#ffffff" onPress={close} className="p-1.5" />
        </View>
      </View>
      <View className="flex-1 items-center justify-center" testID="memory-body" accessibilityState={{ busy: query.isPending }}>
        {stage}
      </View>
      <ActionSheet visible={menuOpen} onClose={() => setMenuOpen(false)} actions={menu} />
    </SafeAreaView>
  );
}
