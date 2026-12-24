import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import * as MediaLibrary from "expo-media-library";
import { computerTransferNative, type SendProgress, type SendResult } from "../modules/dosya-computer-transfer";
import { errorCode, forgetComputer, greetComputer, pairComputer, savedComputer } from "@/computer-transfer/computer";
import { LINK_PREFIX, parseComputerLink, readComputerLink, type ComputerLink } from "@/computer-transfer/link";
import { formatBytes, formatDuration, formatSpeed } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useColorTheme } from "@/theme/useColorTheme";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import type { MessageKey } from "@/i18n/keys";

type Step = "loading" | "unpaired" | "pairing" | "ready" | "starting" | "sending" | "finished";

/** What went wrong, by the code the computer or the native side gave. */
const PROBLEMS: Record<string, MessageKey> = {
  unreachable: "computer-transfer.error.unreachable",
  disconnected: "computer-transfer.error.disconnected",
  code_used: "computer-transfer.error.codeUsed",
  bad_code: "computer-transfer.error.badCode",
  not_paired: "computer-transfer.error.notPaired",
  disk_full: "computer-transfer.error.computerFull",
  camera_denied: "computer-transfer.error.cameraDenied",
  photos_denied: "computer-transfer.error.photosDenied",
};
/** The ones only the phone's own Settings can put right. */
const IN_SETTINGS = new Set(["unreachable", "camera_denied", "photos_denied"]);

/**
 * Sends the photo library straight to a computer on the same Wi-Fi. The
 * desktop app shows a code (LAN Transfer, Receive from phone); scanning it,
 * here or with the phone's camera, brings the person to this screen paired.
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

  // Opened from the camera app the code is in the route; opened from Settings
  // the last computer is offered. A code opens the door once, so once per code.
  const code = params.t;
  useEffect(() => {
    if (!computerTransferNative) return;
    if (code) {
      if (opened.current === code) return;
      opened.current = code;
      const link = readComputerLink(params);
      if (link) void pair(link);
      else { setProblem("bad_code"); setStep("unpaired"); }
      return;
    }
    void savedComputer().then((c) => {
      setComputer(c);
      setStep(c ? "ready" : "unpaired");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, pair]);

  useEffect(() => {
    const sub = computerTransferNative?.addListener("onProgress", setProgress);
    return () => {
      sub?.remove();
      computerTransferNative?.cancel();
    };
  }, []);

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
    setStep("starting");
    const fail = (why: string) => { setProblem(why); setStep(why === "not_paired" ? "unpaired" : "ready"); };
    try {
      const access = await MediaLibrary.requestPermissionsAsync();
      if (!access.granted) return fail("photos_denied");
      setLimited(access.accessPrivileges === "limited");
      await greetComputer(computer);
      setStep("sending");
      const { name: _name, ...target } = computer;
      const end = await computerTransferNative!.send(target, true);
      setResult(end);
      if (end.outcome === "not_paired") await forgetComputer();
      if (end.outcome === "done") setStep("finished");
      else if (end.outcome === "cancelled") setStep("ready");
      else fail(end.outcome);
    } catch (e) {
      const why = errorCode(e);
      if (why === "not_paired") await forgetComputer();
      fail(why);
    }
  };

  const name = computer?.name ?? "";
  const speed = progress && progress.seconds > 1 ? progress.bytesDone / progress.seconds : 0;
  const left = progress && !progress.planning && speed > 0 ? (progress.bytes - progress.bytesDone) / speed : null;
  const percent = progress?.bytes ? Math.min(100, Math.floor((progress.bytesDone / progress.bytes) * 100)) : 0;

  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t("computer-transfer.heading.sendToComputer") }} />
      <Screen underNativeHeader>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
          <View className="items-center px-2 pb-6 pt-4">
            <View className="mb-4 h-16 w-16 items-center justify-center rounded-2xl bg-secondary">
              <Icon name={step === "finished" ? "checkmark-circle" : "desktop"} size={32} color={tokens.primary} />
            </View>
            <Text className="text-center text-xl font-bold text-foreground" accessibilityRole="header">
              {step === "finished" ? t("computer-transfer.heading.allOnYourComputer")
                : step === "sending" ? t("computer-transfer.status.sendingTo", { name })
                : t("computer-transfer.heading.copyPhotosToYourComputer")}
            </Text>
            {step === "unpaired" || step === "ready" ? (
              <Text className="mt-2 text-center text-sm text-muted-foreground">{t("computer-transfer.description.straightOverWiFi")}</Text>
            ) : null}
          </View>

          {!computerTransferNative ? (
            <Text className="text-center text-sm text-muted-foreground">{t("computer-transfer.error.updateTheApp")}</Text>
          ) : null}

          {problem ? (
            <View testID="transfer-problem" accessibilityRole="alert" className="mb-4 rounded-2xl border border-border bg-card p-4">
              <View className="flex-row items-start gap-2">
                <Icon name="warning" size={18} color={tokens.destructive} />
                <Text className="flex-1 text-sm text-foreground">{t(PROBLEMS[problem] ?? "computer-transfer.error.failed")}</Text>
              </View>
              {IN_SETTINGS.has(problem) ? (
                <Button variant="ghost" title={t("onboarding.action.openSettings")} onPress={() => void Linking.openSettings().catch(() => {})} />
              ) : null}
            </View>
          ) : null}

          {step === "unpaired" ? (
            <>
              <View className="mb-4 rounded-2xl border border-border bg-card p-4">
                <Text className="text-sm text-foreground">{t("computer-transfer.description.stepOne")}</Text>
                <Text className="mt-2 text-sm text-foreground">{t("computer-transfer.description.stepTwo")}</Text>
              </View>
              <Button testID="scan-code" title={t("computer-transfer.action.scanCode")} onPress={() => void scan()} />
            </>
          ) : null}

          {step === "pairing" || step === "starting" ? (
            <Button loading title={t("computer-transfer.status.connectingTo", { name })} onPress={() => {}} />
          ) : null}

          {step === "ready" ? (
            <>
              <View className="mb-4 flex-row items-center gap-3 rounded-2xl border border-border bg-card p-4">
                <Icon name="desktop" size={20} color={tokens.primary} />
                <Text testID="computer-name" className="flex-1 text-base text-foreground" numberOfLines={1}>{name}</Text>
              </View>
              <Button testID="send-all" title={t("computer-transfer.action.sendAll")} onPress={() => void send()} />
              <Button testID="scan-other" variant="ghost" title={t("computer-transfer.action.useAnotherComputer")} onPress={() => void scan()} />
              <Text className="mt-2 text-center text-xs text-muted-foreground">{t("computer-transfer.description.keepReceiveOpen")}</Text>
            </>
          ) : null}

          {step === "sending" ? (
            <>
              <View className="rounded-2xl border border-border bg-card p-4">
                <View
                  accessibilityRole="progressbar"
                  accessibilityLabel={t("computer-transfer.status.sendingTo", { name })}
                  accessibilityValue={{ min: 0, max: 100, now: percent }}
                  className="h-2 overflow-hidden rounded-full bg-secondary"
                >
                  <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
                </View>
                <Text testID="transfer-count" className="mt-3 text-base text-foreground">
                  {progress
                    ? t("computer-transfer.status.doneOfTotal", { done: progress.filesDone, total: progress.files })
                    : t("computer-transfer.status.lookingAtPhotos")}
                </Text>
                {progress ? (
                  <Text className="mt-1 text-sm text-muted-foreground">
                    {[
                      t("computer-transfer.status.bytesOfTotal", { done: formatBytes(progress.bytesDone), total: formatBytes(progress.bytes) }),
                      speed > 0 ? formatSpeed(speed) : null,
                      left !== null && left > 0 ? t("computer-transfer.status.timeLeft", { time: formatDuration(left) }) : null,
                    ].filter(Boolean).join(" · ")}
                  </Text>
                ) : null}
              </View>
              <Text className="my-4 text-center text-sm text-muted-foreground">{t("computer-transfer.description.keepThisOpen")}</Text>
              <Button testID="stop" variant="ghost" title={t("computer-transfer.action.stop")} onPress={() => computerTransferNative?.cancel()} />
            </>
          ) : null}

          {step === "finished" && result ? (
            <>
              <View testID="transfer-result" className="mb-4 rounded-2xl border border-border bg-card p-4">
                <Text className="text-base text-foreground">
                  {t("computer-transfer.status.filesSent", { count: result.filesDone })}
                </Text>
                <Text className="mt-1 text-sm text-muted-foreground">
                  {t("computer-transfer.status.sizeInTime", { size: formatBytes(result.bytesDone), time: formatDuration(result.seconds) })}
                </Text>
                {result.already > 0 ? (
                  <Text className="mt-1 text-sm text-muted-foreground">{t("computer-transfer.status.alreadyThere", { count: result.already })}</Text>
                ) : null}
                {result.failed > 0 ? (
                  <Text testID="transfer-failed" className="mt-1 text-sm text-destructive">{t("computer-transfer.error.someNotRead", { count: result.failed })}</Text>
                ) : null}
              </View>
              <Button testID="send-again" title={t("computer-transfer.action.sendNewPhotos")} onPress={() => void send()} />
            </>
          ) : null}

          {limited && step !== "unpaired" ? (
            <Text testID="limited-access" className="mt-4 text-center text-xs text-muted-foreground">{t("computer-transfer.description.limitedAccess")}</Text>
          ) : null}
        </ScrollView>
      </Screen>
    </>
  );
}
