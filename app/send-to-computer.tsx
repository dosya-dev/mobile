import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, ScrollView, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as MediaLibrary from "expo-media-library";
import { computerTransferNative, type LibraryLook, type SendProgress, type SendResult } from "../modules/dosya-computer-transfer";
import { errorCode, forgetComputer, greetComputer, pairComputer, savedComputer, sendTo } from "@/computer-transfer/computer";
import { LINK_PREFIX, isPage, parseComputerLink, readComputerLink, type ComputerLink } from "@/computer-transfer/link";
import { PhotoWall, WALL_TILES } from "@/computer-transfer/PhotoWall";
import { Speed } from "@/computer-transfer/speed";
import { formatBytes, formatDuration, formatSpeed } from "@/lib/format";
import { formatDateWith, formatNumber } from "@/lib/format-locale";
import { useT } from "@/lib/i18n";
import { useColorTheme } from "@/theme/useColorTheme";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import type { MessageKey } from "@/i18n/keys";

type Step = "loading" | "confirm" | "unpaired" | "pairing" | "ready" | "starting" | "sending" | "finished";

/** What went wrong, by the code the computer or the native side gave. */
const PROBLEMS: Record<string, MessageKey> = {
  // Only iOS has a switch for the local network.
  unreachable: Platform.OS === "android" ? "computer-transfer.error.unreachableAndroid" : "computer-transfer.error.unreachable",
  disconnected: "computer-transfer.error.disconnected",
  code_used: "computer-transfer.error.codeUsed",
  bad_code: "computer-transfer.error.badCode",
  not_paired: "computer-transfer.error.notPaired",
  page_unreachable: "computer-transfer.error.pageUnreachable",
  page_gone: "computer-transfer.error.pageGone",
  offline: "computer-transfer.error.offline",
  update_app: "computer-transfer.error.updateTheApp",
  disk_full: "computer-transfer.error.computerFull",
  camera_denied: "computer-transfer.error.cameraDenied",
  photos_denied: "computer-transfer.error.photosDenied",
  scanner_missing: "computer-transfer.error.scannerMissing",
};
/** The ones only the phone's own Settings can put right. */
const IN_SETTINGS = new Set(["camera_denied", "photos_denied", ...(Platform.OS === "android" ? [] : ["unreachable"])]);

/** Named, or Android asks about music as well. */
const askForPhotos = () => MediaLibrary.requestPermissionsAsync(false, ["photo", "video"]);

/** Squares without a picture: access not given yet, or a binary from before the wall. */
const NO_PICTURES: string[] = Array(WALL_TILES).fill("");

/**
 * Sends the photo library straight to a computer on the same Wi-Fi. The
 * desktop app shows a code (LAN Transfer, Receive from phone), and so does
 * dosya.dev/phone-to-computer in a browser. Scanned here it pairs at once;
 * opened as a link, from the camera app or anywhere else, it asks first. Works
 * signed out: nothing here needs an account.
 */
export default function SendToComputer() {
  const t = useT();
  const { tokens } = useColorTheme();
  const params = useLocalSearchParams<Record<string, string>>();
  const [step, setStep] = useState<Step>("loading");
  const [computer, setComputer] = useState<ComputerLink | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  const [look, setLook] = useState<LibraryLook | null>(null);
  const [speed, setSpeed] = useState(0);
  const recent = useRef(new Speed());
  const router = useRouter();
  const opened = useRef<string | null>(null);

  const pair = useCallback(async (link: ComputerLink) => {
    setProblem(null);
    setComputer(link);
    setStep("pairing");
    try {
      setComputer(await pairComputer(link));
      setStep("ready");
    } catch (e) {
      setProblem(errorCode(e));
      setStep("unpaired");
    }
  }, []);

  const offerSaved = async () => {
    const saved = await savedComputer();
    setComputer(saved);
    setStep(saved ? "ready" : "unpaired");
  };

  // Opened from the camera app the code is in the route; opened from Settings
  // the last computer is offered. A code opens the door once, so once per code.
  const code = params.t || params.k;
  useEffect(() => {
    if (!computerTransferNative) return;
    if (code) {
      if (opened.current === code) return;
      opened.current = code;
      const link = readComputerLink(params);
      // Any page or app can open this link, so the person says yes first.
      if (link) { setProblem(null); setComputer(link); setStep("confirm"); }
      else { setProblem("bad_code"); setStep("unpaired"); }
      return;
    }
    void offerSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, pair]);

  useEffect(() => {
    const sub = computerTransferNative?.addListener("onTransferProgress", (p) => {
      setProgress(p);
      setSpeed(recent.current.add(p.seconds, p.bytesDone));
    });
    return () => {
      sub?.remove();
      computerTransferNative?.cancel();
      computerTransferNative?.closePage?.();
    };
  }, []);

  // With a computer to send to, the next thing needed is the photos: ask now,
  // and show them. A no is not a problem yet; it is when sending starts.
  const connected = step === "ready";
  useEffect(() => {
    if (!connected || look) return;
    let gone = false;
    void (async () => {
      const access = await askForPhotos();
      if (gone || !access.granted) return;
      setLimited(access.accessPrivileges === "limited");
      const found = await computerTransferNative?.look?.(WALL_TILES);
      if (!gone && found) setLook(found);
    })().catch(() => {});
    return () => { gone = true; };
  }, [connected, look]);

  const scan = async () => {
    setProblem(null);
    try {
      const text = await computerTransferNative!.scan(LINK_PREFIX, t("computer-transfer.label.pointTheCamera"));
      if (text === null) return;
      const link = parseComputerLink(text);
      if (link) await pair(link);
      else setProblem("bad_code");
    } catch (e) {
      setProblem(errorCode(e));
    }
  };

  const send = async () => {
    if (!computer) return;
    setProblem(null);
    setProgress(null);
    setResult(null);
    setSpeed(0);
    recent.current = new Speed();
    setStep("starting");
    const fail = (why: string) => { setProblem(why); setStep(why === "not_paired" || why === "page_gone" ? "unpaired" : "ready"); };
    try {
      const access = await askForPhotos();
      if (!access.granted) return fail("photos_denied");
      setLimited(access.accessPrivileges === "limited");
      await greetComputer(computer);
      setStep("sending");
      const end = await sendTo(computer);
      setResult(end);
      if (end.outcome === "not_paired") await forgetComputer();
      if (end.outcome === "done") setStep("finished");
      else if (end.outcome === "cancelled") setStep("ready");
      // A page shows a new code when it loses the phone. One line that broke is not that.
      else fail(end.outcome === "disconnected" && isPage(computer) ? "page_gone" : end.outcome);
    } catch (e) {
      const why = errorCode(e);
      if (why === "not_paired") await forgetComputer();
      fail(why);
    }
  };

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  const name = computer?.name ?? "";
  const counting = !progress || progress.planning;
  const share = !counting && progress.bytes > 0 ? Math.min(1, progress.bytesDone / progress.bytes) : 0;
  const percent = Math.floor(share * 100);
  const left = !counting && speed > 0 ? (progress.bytes - progress.bytesDone) / speed : 0;
  const scanning = step === "unpaired" || step === "pairing";
  const nothingNew = !!result && result.filesDone === 0 && result.failed === 0;

  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t("computer-transfer.heading.sendToComputer") }} />
      <Screen underNativeHeader>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
          {!computerTransferNative ? (
            <Text className="text-center text-sm text-muted-foreground">{t("computer-transfer.error.updateTheApp")}</Text>
          ) : null}

          {computerTransferNative && step !== "loading" ? (
            <View className="mb-6">
              <PhotoWall tiles={look?.tiles ?? NO_PICTURES} sent={step === "finished" ? 1 : step === "sending" ? share : 0}>
                {scanning ? (
                  <View className="h-36 w-36 items-center justify-center rounded-2xl border border-border bg-card">
                    <Icon name="scan-outline" size={80} color={tokens.foreground} />
                  </View>
                ) : null}
              </PhotoWall>
            </View>
          ) : null}

          {problem ? (
            <View testID="transfer-problem" accessibilityRole="alert" className="mb-5 rounded-2xl border border-border bg-card p-4">
              <View className="flex-row items-start gap-2">
                <Icon name="warning" size={18} color={tokens.destructive} />
                <Text className="flex-1 text-sm text-foreground">{t(PROBLEMS[problem] ?? "computer-transfer.error.failed")}</Text>
              </View>
              {IN_SETTINGS.has(problem) ? (
                <Button variant="ghost" title={t("onboarding.action.openSettings")} onPress={() => void Linking.openSettings().catch(() => {})} />
              ) : null}
            </View>
          ) : null}

          {scanning && computerTransferNative ? (
            <View className="gap-3">
              <Heading>{t("computer-transfer.heading.copyYourLibrary")}</Heading>
              <Body>{t("computer-transfer.description.openOnComputer")}</Body>
              <Body>{t("computer-transfer.description.noCable")}</Body>
            </View>
          ) : null}

          {step === "confirm" && computer ? (
            <View testID="confirm-computer" className="gap-3">
              <Heading>{t("computer-transfer.heading.connectTo", { name })}</Heading>
              <Body>{t("computer-transfer.description.onlyYourComputer")}</Body>
              {isPage(computer) ? null : <Body>{computer.hosts.join(", ")}</Body>}
            </View>
          ) : null}

          {step === "ready" || step === "starting" ? (
            <View className="gap-3">
              <Computer name={name} />
              <Heading>
                {look?.count ? t("computer-transfer.heading.photosAndVideos", { count: look.count }) : t("computer-transfer.heading.readyWhenYouAre")}
              </Heading>
              <Body>{t("computer-transfer.description.fullQuality")}</Body>
              <Body>{t("computer-transfer.description.keepReceiveOpen")}</Body>
            </View>
          ) : null}

          {step === "sending" ? (
            <View className="gap-3">
              <Computer name={name} />
              <Text
                testID="time-left"
                accessibilityRole="header"
                numberOfLines={1}
                adjustsFontSizeToFit
                className={(left > 0 ? "text-5xl" : "text-3xl") + " font-bold text-foreground"}
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {counting ? t("computer-transfer.status.countingPhotos")
                  : left > 0 ? t("computer-transfer.status.timeLeft", { time: formatDuration(left) })
                  : t("computer-transfer.status.sending")}
              </Text>
              <View
                accessibilityRole="progressbar"
                accessibilityLabel={t("computer-transfer.status.sendingTo", { name })}
                accessibilityValue={{ min: 0, max: 100, now: percent }}
                className="h-2 overflow-hidden rounded-full bg-secondary"
              >
                <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
              </View>
              {progress ? (
                <View className="flex-row justify-between gap-3">
                  <Text testID="transfer-count" className="text-base font-semibold text-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                    {t("computer-transfer.status.doneOfTotal", { done: formatNumber(progress.filesDone), total: formatNumber(progress.files) })}
                  </Text>
                  {speed > 0 ? (
                    <Text className="text-base text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>{formatSpeed(speed)}</Text>
                  ) : null}
                </View>
              ) : null}
              {progress?.takenAt ? (
                <Body>{t("computer-transfer.status.copyingMonth", { month: formatDateWith(progress.takenAt / 1000, { month: "long", year: "numeric" }) })}</Body>
              ) : null}
              <Body>{t("computer-transfer.description.keepThisOpen")}</Body>
            </View>
          ) : null}

          {step === "finished" && result ? (
            <View testID="transfer-result" className="gap-3">
              {result.failed === 0 ? (
                <View className="h-11 w-11 items-center justify-center rounded-full bg-brand">
                  <Icon name="checkmark" size={24} color={tokens.brandForeground} />
                </View>
              ) : null}
              <Heading>
                {result.failed > 0 ? t("computer-transfer.heading.someNotSent")
                  : nothingNew ? t("computer-transfer.heading.nothingNew")
                  : t("computer-transfer.heading.everythingIsThere")}
              </Heading>
              {result.filesDone > 0 ? (
                <View>
                  <Text className="text-base font-semibold text-foreground">{t("computer-transfer.status.filesSent", { count: result.filesDone })}</Text>
                  <Body>{t("computer-transfer.status.sizeInTime", { size: formatBytes(result.bytesDone), time: formatDuration(result.seconds) })}</Body>
                </View>
              ) : null}
              {result.already > 0 ? <Body>{t("computer-transfer.status.alreadyThere", { count: result.already })}</Body> : null}
              {result.failed > 0 ? (
                <Text testID="transfer-failed" className="text-base text-destructive">{t("computer-transfer.error.someNotRead", { count: result.failed })}</Text>
              ) : null}
              <Body>{t("computer-transfer.description.stillOnThisPhone")}</Body>
            </View>
          ) : null}

          {limited && !scanning ? (
            <Text testID="limited-access" className="mt-4 text-sm text-muted-foreground">{t("computer-transfer.description.limitedAccess")}</Text>
          ) : null}
        </ScrollView>

        <View className="pb-2 pt-3">
          {step === "confirm" && computer ? (
            <>
              <Button testID="connect" variant="brand" title={t("computer-transfer.action.connect")} onPress={() => void pair(computer)} />
              <Button testID="do-not-connect" variant="ghost" title={t("common.cancel")} onPress={() => void offerSaved()} />
            </>
          ) : null}
          {step === "unpaired" && computerTransferNative ? (
            <Button testID="scan-code" variant="brand" title={t("computer-transfer.action.scanCode")} onPress={() => void scan()} />
          ) : null}
          {step === "pairing" || step === "starting" ? (
            <Button loading variant="brand" title={t("computer-transfer.status.connectingTo", { name })} onPress={() => {}} />
          ) : null}
          {step === "ready" ? (
            <>
              <Button testID="send-all" variant="brand" title={t("computer-transfer.action.copyEverything")} onPress={() => void send()} />
              <Button testID="scan-other" variant="ghost" title={t("computer-transfer.action.useAnotherComputer")} onPress={() => void scan()} />
            </>
          ) : null}
          {step === "sending" ? (
            <Button testID="stop" variant="ghost" title={t("computer-transfer.action.stop")} onPress={() => computerTransferNative?.cancel()} />
          ) : null}
          {step === "finished" && result ? (
            <>
              {result.failed > 0 ? (
                <Button testID="send-again" variant="brand" title={t("computer-transfer.action.copyEverything")} onPress={() => void send()} />
              ) : null}
              <Button testID="close" variant={result.failed > 0 ? "ghost" : "brand"} title={t("computer-transfer.action.done")} onPress={close} />
            </>
          ) : null}
        </View>
      </Screen>
    </>
  );
}

function Heading({ children }: { children: string }) {
  return <Text accessibilityRole="header" className="text-3xl font-bold text-foreground">{children}</Text>;
}

function Body({ children }: { children: string }) {
  return <Text className="text-base text-muted-foreground">{children}</Text>;
}

/** The computer the photos go to, with the dot that says it is connected. */
function Computer({ name }: { name: string }) {
  const { tokens } = useColorTheme();
  return (
    <View className="flex-row items-center gap-2.5">
      <Icon name="desktop" size={20} color={tokens.foreground} />
      <Text testID="computer-name" className="shrink text-base text-foreground" numberOfLines={1}>{name}</Text>
      <View className="h-2 w-2 rounded-full bg-brand" />
    </View>
  );
}
