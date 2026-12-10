// /album/memories-settings: the person's own switch for Memories and what
// they hid, each with "Show again". Opened from the settings icon on Album >
// Photos. Everything here is per person: nobody else's Memories change.
// A role whose prefs read answers 403 gets a calm note, never a retry.
// Mirrors web's pages/album/memories-settings.tsx.
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Image as ExpoImage } from "expo-image";
import { Stack } from "expo-router";
import { Icon, type IconName } from "@/ui/Icon";
import { ErrorState, InlineEmptyState } from "@/ui/EmptyState";
import { SettingsRow } from "@/ui/SettingsRow";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { isForbidden } from "@/album/api";
import { useMemoryPrefs, useMemoryWrites } from "@/album/hooks";
import { useAlbumEnabled, useAlbumMemoriesEnabled, useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { coverSource } from "@/album/components/AlbumCard";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { memoryKeyLabel } from "@/album/memories/memoryTitle";

/** A list of hidden things; with nothing in it, a quiet inline card says so. */
function Section({ title, empty, icon, testID, children }: { title: string; empty: boolean; icon: IconName; testID: string; children: ReactNode }) {
  const t = useT();
  return (
    <View className="gap-1 px-4 pt-6">
      <Text accessibilityRole="header" className="pb-1 text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{title}</Text>
      {empty ? <InlineEmptyState testID={`${testID}-empty`} icon={icon} title={t("album.memories.noneHidden")} /> : children}
    </View>
  );
}

function ShowAgain({ label, onPress, busy, testID }: { label: string; onPress: () => void; busy: boolean; testID: string }) {
  const t = useT();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${t("album.memories.showAgain")}, ${label}`}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={onPress}
      hitSlop={6}
      className="min-h-[36px] justify-center rounded-full border border-border px-3.5"
      style={{ opacity: busy ? 0.6 : 1 }}
    >
      <Text className="text-[13px] text-foreground" style={{ fontFamily: fonts.medium }}>{t("album.memories.showAgain")}</Text>
    </Pressable>
  );
}

function HiddenRow({ label, onShow, busy, testID }: { label: string; onShow: () => void; busy: boolean; testID: string }) {
  return (
    <View className="min-h-[52px] flex-row items-center gap-3 border-b border-border py-2">
      <Text className="min-w-0 flex-1 text-[15px] text-foreground" numberOfLines={1}>{label}</Text>
      <ShowAgain testID={testID} label={label} busy={busy} onPress={onShow} />
    </View>
  );
}

export default function MemoriesSettingsScreen() {
  const t = useT();
  const { tokens } = useColorTheme();
  const { wsId } = useAlbumWorkspace();
  const albumOn = useAlbumEnabled();
  const memoriesOn = useAlbumMemoriesEnabled();
  const prefs = useMemoryPrefs(wsId, memoriesOn);
  const writes = useMemoryWrites(wsId);

  const fail = () => toast(t("common.error.somethingWentWrong"), "error");
  const run = (p: Promise<unknown>) => { p.catch(fail); };
  const busy = writes.undismiss.isPending || writes.unhideFiles.isPending;

  let body: ReactNode;
  if (!memoriesOn) {
    // Album on but Memories not turned on for the workspace names Memories, not Album.
    body = (
      <AlbumEmpty
        testID="memories-settings-off"
        icon="images-outline"
        title={albumOn ? t("album.memories.notAvailable") : t("album.empty.albumIsNotAvailableInThisWorkspace")}
      />
    );
  } else if (prefs.isPending) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="memories-settings-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (prefs.isError) {
    body = isForbidden(prefs.error) ? (
      <Text testID="memories-no-access" className="px-4 pt-6 text-sm leading-5 text-muted-foreground">{t("album.memories.settingsNoAccess")}</Text>
    ) : (
      <ErrorState
        testID="memories-settings-error"
        icon="sparkles"
        cards="photos"
        title={t("album.memories.settingsErrorTitle")}
        body={t("album.memories.errorBody")}
        onRetry={() => void prefs.refetch()}
      />
    );
  } else {
    const p = prefs.data;
    const on = !p.memories_off;
    body = (
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="mx-4 mt-4 overflow-hidden rounded-2xl bg-card">
          <SettingsRow
            label={t("album.memories.show")}
            description={t("album.memories.showHint")}
            toggle={{ value: on, onValueChange: (v) => run(writes.setOff.mutateAsync(!v)), disabled: writes.setOff.isPending, testID: "memories-switch" }}
            testID="memories-switch-row"
          />
        </View>

        <Section title={t("album.memories.hiddenMemories")} empty={p.dismissed.length === 0} icon="sparkles" testID="hidden-memories">
          <View testID="hidden-memories">
            {p.dismissed.map((d) => (
              <HiddenRow key={d.key} testID={`show-again-${d.key}`} label={memoryKeyLabel(d.key)} busy={busy} onShow={() => run(writes.undismiss.mutateAsync(d.key))} />
            ))}
          </View>
        </Section>

        <Section title={t("album.memories.hiddenDays")} empty={p.hidden_days.length === 0} icon="calendar-outline" testID="hidden-days">
          <View testID="hidden-days">
            {p.hidden_days.map((md) => (
              <HiddenRow key={md} testID={`show-again-day:${md}`} label={memoryKeyLabel(`day:${md}`)} busy={busy} onShow={() => run(writes.undismiss.mutateAsync(`day:${md}`))} />
            ))}
          </View>
        </Section>

        <Section title={t("album.memories.hiddenPhotos")} empty={p.hidden_files.length === 0} icon="image-outline" testID="hidden-photos">
          <View testID="hidden-photos" className="flex-row flex-wrap gap-3 pt-1">
            {p.hidden_files.map((f) => (
              <View key={f.id} className="w-[30%] gap-2">
                <View className="aspect-square w-full overflow-hidden rounded-lg bg-muted">
                  {f.mime_type?.startsWith("image/") || f.mime_type?.startsWith("video/") ? (
                    <ExpoImage source={coverSource(f.id)} style={{ width: "100%", height: "100%" }} contentFit="cover" cachePolicy="disk" recyclingKey={f.id} accessibilityIgnoresInvertColors />
                  ) : (
                    <View className="flex-1 items-center justify-center"><Icon name="image-outline" size={22} color={tokens.mutedForeground} /></View>
                  )}
                </View>
                <ShowAgain testID={`show-again-file-${f.id}`} label={f.name} busy={busy} onPress={() => run(writes.unhideFiles.mutateAsync([f.id]))} />
              </View>
            ))}
          </View>
        </Section>
      </ScrollView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: t("album.memories.settings") }} />
      {body}
    </SafeAreaView>
  );
}
