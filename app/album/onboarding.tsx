// /album/onboarding: Album's first visit in a workspace on this phone (not the
// app's first run), in the Vault intro's style (src/vault/ui/onboarding) so
// the two read as siblings: three slides, swiped or stepped through, each
// filling the screen (the picture scales with the screen height, the buttons
// sit at the bottom above the safe area).
//   1. Your photos get a home: how many photos Files already holds, what
//      Album is, and "Show my photos" (or "Continue" while there are none or
//      the count is loading).
//   2. Back up this phone: "Set up backup" opens the backup settings.
//   3. Move from Google Photos: "Start the move" opens the web Takeout import.
// It marks itself seen as it opens, so it shows once however it is left
// (Skip, the main button, or back). With `only=people` it is the People step
// on its own (Album opens that on later visits while Personas needs setting
// up), and either button closes it. The People step is no longer part of the
// intro: Album offers it on its own from the next launch.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FlatList, Linking, Platform, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/ui/Button";
import { Icon, type IconName } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { layoutIsRtl } from "@/lib/direction";
import { pageFromOffset } from "@/viewer/pagerIndex";
import { useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { markAlbumOnboarded } from "@/album/onboardingState";
import { useAlbumPeopleStep } from "@/album/useAlbumPeopleStep";
import { countLibraryPhotos } from "@/album/api";
import { GooglePhotosMoveArt, PhoneBackupArt, PhotosHomeArt } from "@/album/components/IntroArt";
import { OnboardingFrame, OnboardingHeading, PrimaryPill, QuietButton } from "@/vault/ui/onboarding/OnboardingFrame";

/** The web app's Google Takeout import, where the move from Google Photos starts. */
export const GOOGLE_TAKEOUT_IMPORT_URL = "https://app.dosya.dev/integrations/google-takeout";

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
      {wsId ? (only === "people" ? <PeopleOnly key={wsId} wsId={wsId} /> : <Intro key={wsId} wsId={wsId} />) : null}
    </>
  );
}

const SLIDES = ["home", "backup", "move"] as const;
type Slide = (typeof SLIDES)[number];

function Intro({ wsId }: { wsId: string }) {
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // The same scale as the Vault intro: the picture grows with the screen.
  const artHeight = Math.round(Math.min(330, Math.max(210, height * 0.38)));
  const pager = useRef<FlatList<Slide>>(null);
  const [index, setIndex] = useState(0);
  const slide = SLIDES[index];
  const last = index === SLIDES.length - 1;

  useEffect(() => {
    void markAlbumOnboarded(wsId);
  }, [wsId]);

  const { data: total } = useQuery({
    queryKey: ["album-onboarding-total", wsId],
    queryFn: () => countLibraryPhotos(wsId),
    enabled: !!wsId,
  });
  const found = !!total && total > 0;

  const finish = () => router.back();
  const goTo = (next: number) => {
    setIndex(next);
    pager.current?.scrollToIndex({ index: next, animated: true });
  };
  const showLabel = found ? t("album.action.showMyPhotos") : t("common.continue");

  const copy: Record<Slide, { title: string; body: string }> = {
    home: { title: t("album.heading.yourPhotosGetAHome"), body: t("album.description.albumShowsEveryPhotoInThisWorkspaceByDatePersonAndPlace") },
    backup: { title: t("album.heading.backUpThisPhone"), body: t("album.description.newPhotosGoToDosyaOnTheirOwn") },
    move: { title: t("album.heading.moveFromGooglePhotos"), body: t("album.description.photosKeepTheDateTheyWereTakenAlbumsComeAlong") },
  };

  // Each slide's own action leads; Next (or, on the last, the way into Album) follows.
  let footer: ReactNode;
  if (slide === "home") {
    footer = (
      <>
        <PrimaryPill title={showLabel} onPress={finish} testID="album-intro-show" />
        <QuietButton title={t("album.action.next")} onPress={() => goTo(1)} testID="album-intro-next" />
      </>
    );
  } else if (slide === "backup") {
    footer = (
      <>
        <PrimaryPill
          title={t("album.action.setUpBackup")}
          onPress={() => {
            // Coming back from the settings lands on the next slide.
            goTo(2);
            router.push("/backup-settings");
          }}
          testID="album-intro-setup-backup"
        />
        <QuietButton title={t("album.action.next")} onPress={() => goTo(2)} testID="album-intro-next" />
      </>
    );
  } else {
    footer = (
      <>
        <PrimaryPill title={t("album.action.startTheMove")} onPress={() => void openTakeoutImport()} testID="album-intro-start-move" />
        <QuietButton title={showLabel} onPress={finish} testID="album-intro-show" />
      </>
    );
  }

  return (
    <OnboardingFrame
      testID={`album-intro-${slide}`}
      onBack={index > 0 ? () => goTo(index - 1) : undefined}
      onClose={finish}
      endAction={last ? undefined : { label: t("album.action.skip"), onPress: finish, testID: "album-intro-skip" }}
      footer={
        <>
          {footer}
          {/* Album is a stack screen with no tab bar under it, so the frame's footer keeps clear of the home indicator here. */}
          <View style={{ height: insets.bottom }} />
        </>
      }
    >
      <FlatList
        testID="album-intro-pager"
        ref={pager}
        data={SLIDES}
        keyExtractor={(s) => s}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        getItemLayout={(_d, i) => ({ length: width, offset: width * i, index: i })}
        // Same reading as the Vault intro's pager: the offset stays left based in RTL.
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
          <View style={{ width }} className="pt-2" testID={`album-intro-slide-${item}`}>
            {item === "home" ? <PhotosHomeArt height={artHeight} /> : item === "backup" ? <PhoneBackupArt height={artHeight} /> : <GooglePhotosMoveArt height={artHeight} />}
            <View className="mt-11 gap-4 px-7">
              {item === "home" ? <CountChip total={total} /> : null}
              <OnboardingHeading title={copy[item].title} body={copy[item].body} />
            </View>
          </View>
        )}
      />
      <Dots top={8 + artHeight + 18} index={index} count={SLIDES.length} label={t("vault.accessibility.slideIndexOfCount", { index: index + 1, count: SLIDES.length })} />
    </OnboardingFrame>
  );
}

/** "We found N photos already in your Files", or "Photos from your files" while there are none or the count loads. */
function CountChip({ total }: { total: number | undefined }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const found = !!total && total > 0;
  return (
    <View testID="album-intro-count" className="min-h-8 flex-row items-center gap-1.5 self-start rounded-full border border-border bg-background px-3 py-1">
      <Icon name="images-outline" size={14} color={tokens.brandText} />
      <Text className="shrink text-xs" style={{ color: tokens.brandText, fontFamily: fonts.medium }}>
        {found ? t("album.label.weFoundCountPhotosAlreadyInYourFiles", { count: total ?? 0 }) : t("album.label.photosFromYourFiles")}
      </Text>
    </View>
  );
}

function Dots(props: { top: number; index: number; count: number; label: string }) {
  return (
    <View
      testID="album-intro-dots"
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

/** The People step on its own: set up (or unlock) Personas, or name the people it found. */
function PeopleOnly({ wsId }: { wsId: string }) {
  const t = useT();
  const router = useRouter();
  const people = useAlbumPeopleStep(wsId);

  useEffect(() => {
    void markAlbumOnboarded(wsId);
  }, [wsId]);

  const finish = () => router.back();
  // On its own the step is only for setting up: once Personas no longer needs
  // that (ready, or no Personas user here), it closes.
  const peopleMode = people?.mode;
  useEffect(() => {
    if (peopleMode && peopleMode !== "setup") router.back();
  }, [peopleMode, router]);
  const openPersonas = () => router.replace("/personas");

  return (
    <SafeAreaView className="flex-1 bg-background" testID="album-onb-people">
      {people?.mode === "setup" ? (
        <StepBody
          hero={<Hero icon="people-outline" />}
          title={t("album.heading.whoSInYourPhotos")}
          subtitle={t("album.description.weNeedYourVaultPassphraseToFindPeople")}
          primary={{ label: people.locked ? t("album.action.unlockVault") : t("album.action.setUp"), onPress: openPersonas }}
          secondary={{ label: t("album.action.notNow"), onPress: finish }}
        />
      ) : null}
      {people?.mode === "faces" ? (
        <StepBody
          hero={<Hero icon="people-outline" />}
          title={t("album.heading.whoSInYourPhotos")}
          subtitle={t("album.description.weFoundCountPeopleNameThemToFindThemInAlbum", { count: people.count })}
          primary={{ label: t("album.action.namePeople"), onPress: openPersonas }}
          secondary={{ label: t("album.action.notNow"), onPress: finish }}
        >
          <Point icon="lock-closed-outline" text={t("album.label.facesAreFoundOnThisPhoneAndStoredEncrypted")} />
        </StepBody>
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

function StepBody({ hero, title, subtitle, children, primary, secondary }: {
  hero: ReactNode;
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
