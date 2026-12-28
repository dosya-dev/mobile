import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import * as Battery from "expo-battery";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { useColorTheme } from "@/theme/useColorTheme";
import { deriveCoverage } from "@/backup/coverage";
import { countByStatus } from "@/backup/ledger";
import { countLibraryAssets, hasPhotoAccess } from "@/backup/scanner";
import { backupHoldReason } from "@/backup/policy";
import { useBackupRun } from "@/backup/runState";
import { resolveBackupDestinations, useBackupSettings } from "@/backup/settings";
import { LIVE_COUNT_POLL_MS } from "@/backup/ui/CoverageRing";
import { engineLabel } from "@/backup/ui/engineStatus";
import { startOvernightRun, type OvernightRun } from "@/backup/ui/overnight";
import { RemindersRow } from "@/backup/ui/RemindersRow";
import { useWorkspaces } from "@/files/hooks";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { usePlayerStore } from "@/player/playerStore";
import { backupCoolingDown, usePacing } from "@/upload/pacing";
import { useUploadStore } from "@/upload/store";
import { blockReasonText, useUploadBlock } from "@/upload/uploadBlock";
import { byteCount } from "@/lib/format-locale";
import { useT } from "@/lib/i18n";
import { isPluggedInSafe } from "../modules/dosya-backup-service";

const KEEP_AWAKE_TAG = "backup-overnight";

/**
 * Whether the charger is in. "waiting" covers unplugged and a reading that
 * could not be taken: the session only runs on a charger the phone reports.
 */
type Power = "unknown" | "waiting" | "plugged";
/** Where this screen's own session is. */
type Session = "none" | "running" | "over";

/**
 * Android reports "not charging" on the charger too, when it holds the battery
 * at a limit or the phone is hot, and the battery library reads that as
 * unplugged. Asking whether a cable is in keeps the session going there.
 */
function powerOf(s: Battery.BatteryState): Power {
  if (isPluggedInSafe() === true) return "plugged";
  return s === Battery.BatteryState.CHARGING || s === Battery.BatteryState.FULL ? "plugged" : "waiting";
}

/**
 * "Back up tonight": the app stays open on the charger with the screen on,
 * which is the one state where neither system decides how long we may run.
 * It ends when the user taps Stop, unplugs the phone or leaves the screen.
 */
export default function BackupOvernightScreen() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const activeId = useWorkspaceStore((s) => s.activeId);
  const workspaces = useWorkspaces();
  const settings = useBackupSettings((s) => s.settings);
  const phase = useBackupRun((s) => s.phase);
  const backgroundJobs = useBackupRun((s) => s.backgroundJobs);
  const uploading = useUploadStore((s) => s.items.some((i) => i.id.startsWith("bk_") && (i.status === "queued" || i.status === "uploading")));
  const blockReason = useUploadBlock((s) => blockReasonText(s, t));

  const [power, setPower] = useState<Power>("unknown");
  const [session, setSession] = useState<Session>("none");
  const [figures, setFigures] = useState<{ uploaded: number; total: number | null; pending: number; failed: number; tooLarge: number } | null>(null);
  const runRef = useRef<OvernightRun | null>(null);
  const passOver = useRef(false);
  const powerRef = useRef<Power>("unknown");
  const focused = useRef(false);

  const namesRef = useRef(workspaces.data);
  useEffect(() => { namesRef.current = workspaces.data; }, [workspaces.data]);

  const readFigures = useCallback(async () => {
    const s = useBackupSettings.getState().settings;
    const destinations = resolveBackupDestinations(useWorkspaceStore.getState().activeId, s);
    const library = await countLibraryAssets(s.filters);
    const sum = { uploaded: 0, total: 0 as number | null, pending: 0, failed: 0, tooLarge: 0 };
    for (const id of destinations) {
      const counts = await countByStatus(id);
      const c = deriveCoverage(counts, library);
      sum.failed += counts.error;
      sum.tooLarge += counts.skipped_large;
      sum.uploaded += c.uploaded;
      sum.pending += c.pending;
      sum.total = sum.total == null || c.total == null ? null : sum.total + c.total;
    }
    setFigures(sum);
  }, []);

  const start = useCallback(async () => {
    if (runRef.current && !passOver.current) return;
    const destinations = resolveBackupDestinations(useWorkspaceStore.getState().activeId, useBackupSettings.getState().settings);
    // The photo question belongs to the Backup tab, which explains it first.
    if (destinations.length === 0 || !(await hasPhotoAccess())) {
      router.replace("/(tabs)/backup");
      return;
    }
    if ((runRef.current && !passOver.current) || !focused.current) return;
    useUploadBlock.getState().setReason(null); // starting here retries a paused backup, as the ring does
    if (!useBackupSettings.getState().settings.overnightBackup) {
      void useBackupSettings.getState().update({ overnightBackup: true }).catch(() => {});
    }
    const run = startOvernightRun(destinations.map((id) => ({ id, name: namesRef.current?.find((w) => w.id === id)?.name })));
    runRef.current = run;
    passOver.current = false;
    setSession("running");
    run.done
      .catch((e: unknown) => {
        // A failed scan must not leave the engine stuck "scanning".
        useBackupRun.getState().idle();
        toast(t("backup.error.backupFailedMsg", { msg: e instanceof Error ? e.message : t("sync.error.unknownError") }), "error");
      })
      .finally(() => {
        if (runRef.current !== run) return;
        // The run is kept: its uploads can still be going out, and Stop has
        // to end those as well.
        passOver.current = true;
        void readFigures().catch(() => {}).finally(() => setSession((s) => (s === "running" ? "over" : s)));
      });
  }, [readFigures, router, t]);
  // The focus effect must not restart (and so end the session) because a
  // translation or a callback changed identity.
  const startRef = useRef(start);
  useEffect(() => { startRef.current = start; }, [start]);

  const end = useCallback((why: "user" | "interrupted") => {
    const run = runRef.current;
    runRef.current = null;
    run?.end(why);
    setSession("none");
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      let heard = false;
      const onPower = (next: Power) => {
        // CHARGING to FULL is the same charger: only plugging in starts.
        if (next === powerRef.current) return;
        powerRef.current = next;
        setPower(next);
        if (next === "plugged") void startRef.current().catch(() => {});
        else end("interrupted");
      };
      const sub = Battery.addBatteryStateListener(({ batteryState }) => {
        heard = true;
        onPower(powerOf(batteryState));
      });
      void Battery.getBatteryStateAsync()
        .catch(() => Battery.BatteryState.UNKNOWN)
        .then((s) => { if (focused.current && !heard) onPower(powerOf(s)); });
      void readFigures().catch(() => {});
      return () => {
        focused.current = false;
        powerRef.current = "unknown"; // coming back reads it, and starts, again
        sub.remove();
        end("interrupted");
      };
    }, [end, readFigures]),
  );

  const engineActive = phase !== "idle" || backgroundJobs > 0 || uploading;
  // The pass can return with its uploads still going out: that is running too.
  const running = power === "plugged" && (session === "running" || (session === "over" && engineActive));
  const finished = session === "over" && !engineActive && figures != null && figures.pending === 0;
  // Over, and yet not everything is backed up: files that failed for good or
  // are above the size limit are no longer pending.
  const failed = finished ? figures.failed : 0;
  const tooLarge = finished ? figures.tooLarge : 0;
  const complete = finished && failed + tooLarge === 0;

  // The screen is held on for exactly as long as work is going on.
  useEffect(() => {
    if (!running) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => { void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {}); };
  }, [running]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { void readFigures().catch(() => {}); }, LIVE_COUNT_POLL_MS);
    return () => {
      clearInterval(timer);
      void readFigures().catch(() => {}); // the last files settle after the last tick
    };
  }, [running, readFigures]);

  const pacing = usePacing();
  const listening = usePlayerStore((s) => s.listening);
  const hold = backupHoldReason(
    { wifiOnly: settings.wifiOnly && !pacing.policyOverride.wifi, chargingOnly: false },
    { connected: pacing.connected, onWifi: pacing.onWifi, charging: true },
  );
  const status = backupCoolingDown(pacing.thermal, listening, pacing.policyOverride.charging)
    ? engineLabel("cooling")
    : hold
      ? engineLabel("holding", hold)
      : engineLabel(phase === "scanning" ? "scanning" : "backing-up");

  const heading = finished
    ? failed > 0
      ? t("backup.error.errorBackupErrorPluralOneItemOtherItemsFailed", { error: failed })
      : tooLarge > 0
        ? t("backup.label.skippedTooLarge", { skipped: byteCount(tooLarge) })
        : t("backup.heading.nothingLeftToBackUp")
    : running
      ? status
      : session === "over"
        ? t("backup.label.stopped")
        : t("backup.heading.plugInToStart");
  const detail = finished
    ? t("backup.description.youCanLockYourPhoneNow")
    : session === "over" && !running
      ? blockReason
      : t("backup.description.keepYourPhonePluggedInTheScreenStaysOnWhileWeBackUpUnplugging");

  const total = figures?.total ?? null;
  const uploaded = figures ? (total == null ? figures.uploaded : Math.min(figures.uploaded, total)) : 0;
  const percent = total ? Math.round((uploaded / total) * 100) : 0;

  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t("backup.action.backUpTonight") }} />
      <Screen underNativeHeader>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
          <View className="items-center rounded-2xl border border-border bg-card px-4 py-8">
            <Icon name={complete ? "checkmark-circle" : "cloud-upload"} size={36} color={tokens.primary} />
            {power === "unknown" ? null : (
              <Text testID="overnight-status" accessibilityRole="header" accessibilityLiveRegion="polite" className="mt-4 text-center text-xl font-semibold text-foreground">
                {heading}
              </Text>
            )}
            {failed > 0 && tooLarge > 0 ? (
              <Text testID="overnight-too-large" className="mt-1 text-center text-base text-foreground">
                {t("backup.label.skippedTooLarge", { skipped: byteCount(tooLarge) })}
              </Text>
            ) : null}
            {figures ? (
              <Text testID="overnight-count" className="mt-2 text-center text-base text-foreground">
                {total == null
                  ? byteCount(uploaded)
                  : t("common.label.sentOfTotal", { sent: byteCount(uploaded), total: byteCount(total) })}
              </Text>
            ) : null}
            {total ? (
              <View className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-input">
                <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
              </View>
            ) : null}
            {detail ? (
              <Text testID="overnight-detail" className="mt-4 text-center text-sm leading-5 text-muted-foreground">
                {detail}
              </Text>
            ) : null}
          </View>

          <View className="mt-4">
            {running ? (
              <Button
                testID="overnight-stop"
                title={t("backup.action.stopBackup")}
                onPress={() => {
                  end("user");
                  router.back();
                }}
              />
            ) : finished && !complete ? (
              <Button
                testID="overnight-not-backed-up"
                title={failed > 0 ? t("backup.error.failedItems") : t("backup.heading.skippedByYourSizeLimit")}
                onPress={() => router.push("/backup-failed")}
              />
            ) : session === "over" && !finished && power === "plugged" && activeId ? (
              <Button testID="overnight-start" title={t("common.action.startBackup")} onPress={() => { void start().catch(() => {}); }} />
            ) : null}
          </View>

          <View className="mt-6 rounded-lg border border-border bg-card">
            <RemindersRow />
          </View>
        </ScrollView>
      </Screen>
    </>
  );
}
