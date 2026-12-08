// /album/onboarding: Album's first visit in a workspace on this phone (not the
// app's first run). Welcome, back up this phone (the existing backup
// settings), photos elsewhere (Google Takeout through the web import page;
// iCloud waits for a later project), people (Personas: name the people found,
// or set up the Vault passphrase Personas needs; skipped when Personas is
// ready and found nobody) and done. It marks itself seen as it opens, so it
// shows once however it is left. With `only=people` it is the People step on
// its own (Album opens that on later visits while Personas needs setting up),
// and either button closes it. Design: canvas OnbWelcome/OnbBackup/OnbImport/
// OnbPeople/OnbDone.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/ui/Button";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { localDigits } from "@/lib/format-locale";
import { useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { markAlbumOnboarded } from "@/album/onboardingState";
import { useAlbumPeopleStep } from "@/album/useAlbumPeopleStep";

/** The web app's Google Takeout import, where the move from Google Photos starts. */
export const GOOGLE_TAKEOUT_IMPORT_URL = "https://app.dosya.dev/integrations/google-takeout";

type Step = "welcome" | "backup" | "import" | "people" | "done";

async function openTakeoutImport(): Promise<void> {
  try {
    await WebBrowser.openBrowserAsync(GOOGLE_TAKEOUT_IMPORT_URL);
  } catch {
    try { await Linking.openURL(GOOGLE_TAKEOUT_IMPORT_URL); } catch { /* nothing can open it */ }
  }
}

export default function AlbumOnboarding() {
  const { ws, only } = useLocalSearchParams<{ ws?: string; only?: string }>();
  const { wsId: activeId } = useAlbumWorkspace();
  const wsId = ws || activeId;
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      {wsId ? <Flow key={wsId} wsId={wsId} peopleOnly={only === "people"} /> : null}
    </>
  );
}

function Flow({ wsId, peopleOnly }: { wsId: string; peopleOnly: boolean }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const people = useAlbumPeopleStep(wsId);
  const [step, setStep] = useState<Step>(peopleOnly ? "people" : "welcome");

  useEffect(() => {
    void markAlbumOnboarded(wsId);
  }, [wsId]);

  // People is decided when it is reached: by then Personas has had the
  // welcome, backup and import steps to start up. Until Personas has its
  // Vault passphrase (mode "setup") it always shows.
  const showPeople = people?.mode === "setup" || people?.mode === "faces";
  const steps = useMemo<Step[]>(
    () => (peopleOnly ? ["people"] : ["welcome", "backup", "import", ...(showPeople ? (["people"] as const) : []), "done"]),
    [peopleOnly, showPeople],
  );
  const index = Math.max(0, steps.indexOf(step));
  const finish = () => router.back();
  const next = () => (peopleOnly ? finish() : setStep(steps[Math.min(index + 1, steps.length - 1)]));
  // On its own the step is only for setting up: once Personas no longer needs
  // that (ready, or no Personas user here), it closes.
  const peopleMode = people?.mode;
  useEffect(() => {
    if (peopleOnly && peopleMode && peopleMode !== "setup") router.back();
  }, [peopleOnly, peopleMode, router]);
  const openPersonas = () => {
    // On its own the step gives way to Personas; in the intro it moves on
    // underneath, so coming back lands on the next step.
    if (peopleOnly) router.replace("/personas");
    else {
      next();
      router.push("/personas");
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-background" testID={`album-onb-${step}`}>
      {peopleOnly ? null : <View className="min-h-[48px] flex-row items-center gap-4 px-6">
        <View
          testID="album-onb-progress"
          accessibilityRole="progressbar"
          accessibilityLabel={t("onboarding.label.stepShownOfTotal", { shown: localDigits(index + 1), total: localDigits(steps.length) })}
          accessibilityValue={{ min: 1, max: steps.length, now: index + 1 }}
          className="flex-1 flex-row gap-1.5"
        >
          {steps.map((s, i) => (
            <View key={s} className={"h-[3px] flex-1 rounded-sm " + (i <= index ? "bg-primary" : "bg-input")} />
          ))}
        </View>
        {step !== "done" ? (
          <Pressable testID="album-onb-skip" accessibilityRole="button" onPress={finish} hitSlop={12} className="min-h-[44px] justify-center">
            <Text className="text-[15px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{t("album.action.skip")}</Text>
          </Pressable>
        ) : null}
      </View>}

      {step === "welcome" ? (
        <StepBody
          hero={<Hero icon="images-outline" />}
          kicker={t("album.label.newInDosyaAlbum")}
          title={t("album.heading.everyPhotoInOnePlaceYouOwn")}
          primary={{ label: t("album.action.getStarted"), onPress: next }}
          secondary={{ label: t("album.action.comingFromGooglePhotos"), onPress: () => setStep("import") }}
        >
          <Point icon="cloud-upload-outline" text={t("album.label.backsUpFromEveryPhoneInTheFamily")} />
          <Point icon="search-outline" text={t("album.label.findAnyoneAndAnyPlace")} />
          <Point icon="folder-outline" text={t("album.label.stillRealFilesTakeThemAnywhereAnyTime")} />
        </StepBody>
      ) : null}

      {step === "backup" ? (
        <StepBody
          hero={<Hero icon="phone-portrait-outline" />}
          title={t("album.heading.backUpThisPhone")}
          subtitle={t("album.description.newPhotosGoToDosyaOnTheirOwn")}
          primary={{
            label: t("album.action.setUpBackup"),
            onPress: () => {
              next();
              router.push("/backup-settings");
            },
          }}
          secondary={{ label: t("album.action.notNow"), onPress: next }}
        />
      ) : null}

      {step === "import" ? (
        <StepBody
          hero={<Hero icon="images" />}
          title={t("album.heading.photosSomewhereElseToo")}
          subtitle={t("album.description.weBringThemOverAndSkipTheOnesYouAlreadyHave")}
          primary={{
            label: t("album.action.startTheMove"),
            onPress: () => {
              next();
              void openTakeoutImport();
            },
          }}
          secondary={{ label: t("album.action.notNow"), onPress: next }}
        >
          <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card p-3.5" testID="album-onb-google">
            <View className="h-11 w-11 items-center justify-center rounded-xl bg-muted">
              <Icon name="images-outline" size={22} color={tokens.foreground} />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.bold }}>{t("album.heading.moveFromGooglePhotos")}</Text>
              <Text className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{t("album.description.photosKeepTheDateTheyWereTakenAlbumsComeAlong")}</Text>
            </View>
          </View>
        </StepBody>
      ) : null}

      {step === "people" && people?.mode === "setup" ? (
        <StepBody
          hero={<Hero icon="people-outline" />}
          title={t("album.heading.whoSInYourPhotos")}
          subtitle={t("album.description.weNeedYourVaultPassphraseToFindPeople")}
          primary={{ label: people.locked ? t("album.action.unlockVault") : t("album.action.setUp"), onPress: openPersonas }}
          secondary={{ label: t("album.action.notNow"), onPress: next }}
        />
      ) : null}

      {step === "people" && people?.mode === "faces" ? (
        <StepBody
          hero={<Hero icon="people-outline" />}
          title={t("album.heading.whoSInYourPhotos")}
          subtitle={t("album.description.weFoundCountPeopleNameThemToFindThemInAlbum", { count: people.count })}
          primary={{ label: t("album.action.namePeople"), onPress: openPersonas }}
          secondary={{ label: t("album.action.notNow"), onPress: next }}
        >
          <Point icon="lock-closed-outline" text={t("album.label.facesAreFoundOnThisPhoneAndStoredEncrypted")} />
        </StepBody>
      ) : null}

      {step === "done" ? (
        <StepBody
          hero={<Hero icon="checkmark-circle-outline" />}
          title={t("album.heading.youReSet")}
          subtitle={t("album.description.albumShowsEveryPhotoInThisWorkspaceByDatePersonAndPlace")}
          primary={{ label: t("album.action.goToPhotos"), onPress: finish }}
        />
      ) : null}
    </SafeAreaView>
  );
}

/** A large soft tile with the step's glyph. */
function Hero({ icon }: { icon: IconName }) {
  const { tokens } = useColorTheme();
  return (
    <View className="mb-7 h-20 w-20 items-center justify-center rounded-3xl bg-muted" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Icon name={icon} size={38} color={tokens.foreground} />
    </View>
  );
}

function Point({ icon, text }: { icon: IconName; text: string }) {
  const { tokens } = useColorTheme();
  return (
    <View className="flex-row items-start gap-3 py-2">
      <View className="h-9 w-9 items-center justify-center rounded-[10px] bg-muted">
        <Icon name={icon} size={19} color={tokens.foreground} />
      </View>
      <Text className="min-w-0 flex-1 pt-1.5 text-[15px] leading-[21px] text-foreground">{text}</Text>
    </View>
  );
}

function StepBody({ hero, kicker, title, subtitle, children, primary, secondary }: {
  hero: ReactNode;
  kicker?: string;
  title: string;
  subtitle?: string;
  children?: ReactNode;
  primary: { label: string; onPress: () => void };
  secondary?: { label: string; onPress: () => void };
}) {
  return (
    <>
      <ScrollView className="flex-1" contentContainerClassName="px-6 pb-6 pt-8" showsVerticalScrollIndicator={false}>
        {hero}
        {kicker ? <Text className="mb-2 text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{kicker}</Text> : null}
        <Text className="text-[28px] leading-[34px] text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text className="mt-3 text-base leading-6 text-muted-foreground">{subtitle}</Text> : null}
        {children ? <View className="mt-6">{children}</View> : null}
      </ScrollView>
      <View className="px-6 pb-6 pt-3">
        <Button testID="album-onb-primary" title={primary.label} onPress={primary.onPress} />
        {secondary ? (
          <Pressable
            testID="album-onb-secondary"
            accessibilityRole="button"
            onPress={secondary.onPress}
            hitSlop={8}
            className="mt-2 min-h-[44px] items-center justify-center"
          >
            <Text className="text-center text-[15px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{secondary.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </>
  );
}
