import { byteCount } from "@/lib/format-locale";
import { t } from "@/lib/i18n";
import type { NetworkKind } from "./network";

export type AttentionId =
  | "finish-setup"
  | "photo-access"
  | "limited-access"
  | "nothing-selected"
  | "choose-what"
  | "excluded"
  | "blocked"
  | "background-refresh-off"
  | "battery-optimised"
  | "samsung-sleep"
  | "low-power-mode"
  | "icloud-waiting"
  | "offline"
  | "waiting-for-wifi"
  | "cellular-data"
  | "plug-in-tonight"
  | "charge-window"
  | "worker-schedule";

export interface AttentionItem {
  id: AttentionId;
  title: string;
  detail: string;
  /** warn: backup is not doing what the user expects. info: a condition worth knowing. */
  tone: "warn" | "info";
  /** Whether tapping the row does something (the screen maps the id to the action). */
  actionable: boolean;
  /** The one action, named, when a chevron alone would not say where the tap goes. */
  actionLabel?: string;
}

/** The phone settings that stop background work, as backgroundBlocks() names them. */
export type BackgroundBlockName = "refreshOff" | "notificationsOff" | "batteryOptimized";

export interface AttentionInput {
  /** Onboarding was skipped: "denied" when photo access is the reason, "other" otherwise. */
  unfinishedSetup: "denied" | "other" | null;
  /** Photo library permission; null until the first read resolves. */
  photoAccess: boolean | null;
  /** iOS limited-library access. */
  limited: boolean;
  filtersMigrated: boolean;
  /** Folder filter set to "include" with no folders. */
  nothingSelected: boolean;
  /** The filters leave part of the phone out (see coverageWarning): the row's words. */
  excluded: { title: string; detail: string } | null;
  /** Auto-backup stopped by the engine (storage limit, etc.). */
  blockReason: string | null;
  network: NetworkKind;
  runActive: boolean;
  /** "ios" / "android"; anything else raises none of the platform rows. */
  platform?: string;
  /** Items left to send (the library count-down, waiting ones included). */
  pending?: number;
  /** For the plug-in row's "{uploaded} of {total}"; total null when the library could not be counted. */
  uploaded?: number;
  total?: number | null;
  /** On the charger right now; null until the first reading. */
  charging?: boolean | null;
  /** iOS Low Power Mode (expo-battery). */
  lowPowerMode?: boolean;
  /** backgroundBlocks(): Background App Refresh off (iOS), battery optimisation on (Android). */
  blocks?: ReadonlyArray<BackgroundBlockName | string>;
  /** expo-device manufacturer, for the Samsung sleeping-apps row. */
  manufacturer?: string | null;
  /** Pending rows whose original is in iCloud and has to come down first. */
  icloudWaiting?: number;
  /** iOS accepted our request for time on the charger (see automaticSchedule.ts). */
  chargeWindowScheduled?: boolean;
  /** iOS could upload on its own if the app saw the whole library. */
  systemUploadsNeedFullAccess?: boolean;
  /** Android: what the backup worker waits for; null when there is none. */
  worker?: { charging: boolean; wifi: boolean } | null;
}

/**
 * Everything the old page said with seven separate cards, as one ordered list.
 * Worst first: a backup that cannot run at all outranks one that is merely
 * waiting. Anything the ring already states (a mid-run Wi-Fi hold) is left
 * out so no fact is printed twice.
 */
export function deriveAttention(i: AttentionInput): AttentionItem[] {
  const out: AttentionItem[] = [];
  if (i.unfinishedSetup) {
    out.push({
      id: "finish-setup",
      title: t("backup.heading.finishSettingUpBackup"),
      detail:
        i.unfinishedSetup === "denied"
          ? t("backup.description.photoAccessIsStillOffSoNothingIsBeingBackedUpYet")
          : t("backup.description.youHaveNotChosenWhatToBackUpYetSoNothingIsRunning"),
      tone: "warn",
      actionable: true,
    });
  }
  // `null` means still checking: never flash this at a user who already granted it.
  if (i.photoAccess === false) {
    out.push({
      id: "photo-access",
      title: t("backup.heading.allowPhotoAccess"),
      detail: t("backup.description.neededToCopyNewPhotosAndVideosIntoYourWorkspaceFullResolutionOriginalsIn"),
      tone: "warn",
      actionable: true,
    });
  }
  if (i.limited) {
    out.push({
      id: "limited-access",
      title: t("backup.heading.limitedPhotoAccess"),
      // One row for the one switch: where full access also lets iOS upload on
      // its own, the reason says so and the button names where the tap goes.
      detail: i.systemUploadsNeedFullAccess
        ? t("backup.description.backgroundUploadsNeedAccessToYourWholeLibraryRightNowWeOnlySeeThe")
        : t("backup.description.onlySelectedPhotosBackUpTapToAllowFullAccessInSettings"),
      tone: "warn",
      actionable: true,
      ...(i.systemUploadsNeedFullAccess ? { actionLabel: t("personas.action.openSettings") } : {}),
    });
  }
  if (i.nothingSelected) {
    out.push({
      id: "nothing-selected",
      title: t("backup.heading.noFoldersSelected"),
      detail: t("backup.description.nothingIsBeingBackedUpChooseAtLeastOneFolder"),
      tone: "warn",
      actionable: true,
    });
  }
  if (!i.filtersMigrated) {
    out.push({
      id: "choose-what",
      title: t("backup.heading.chooseWhatToBackUp"),
      detail: t("backup.description.rightNowThisCoversEveryPhotoAndVideoOnYourDeviceIncludingMediaSaved"),
      tone: "info",
      actionable: true,
    });
  }
  // Not a fault, but the single most misread fact on the page: a total that
  // is smaller than the phone looks like lost photos until this says why.
  if (i.excluded) {
    out.push({ id: "excluded", title: i.excluded.title, detail: i.excluded.detail, tone: "warn", actionable: true });
  }
  if (i.blockReason) {
    const reason = i.blockReason.trim().replace(/[.!?]+$/, "");
    out.push({
      id: "blocked",
      title: t("backup.heading.autoBackupPaused"),
      detail: t("backup.description.reasonTapToRetry", { reason }),
      tone: "warn",
      // Until the last in-flight upload settles the engine press means STOP,
      // so the row waits for the run to actually drain before offering retry.
      actionable: !i.runActive,
    });
  }
  // What the phone's own settings do to background work. Each row is raised
  // only from a reading that says so: backgroundBlocks() reports Background
  // App Refresh off and battery optimisation on; nothing here is assumed.
  const ios = i.platform === "ios";
  const android = i.platform === "android";
  const blocks = i.blocks ?? [];
  if (ios && blocks.includes("refreshOff")) {
    out.push({
      id: "background-refresh-off",
      title: t("backup.heading.backgroundAppRefreshIsOff"),
      detail: t("backup.description.backgroundAppRefreshIsOffForDosyaSoWeCanOnlyUploadWhileTheApp"),
      tone: "warn",
      actionable: true,
    });
  }
  if (android && blocks.includes("batteryOptimized")) {
    out.push({
      id: "battery-optimised",
      title: t("backup.heading.allowBackgroundActivity"),
      detail: t("backup.description.androidLimitsHowOftenWeCanRunInTheBackgroundAllowBackgroundActivity"),
      tone: "warn",
      actionable: true,
      actionLabel: t("backup.action.openBatterySettings"),
    });
  }
  if (android && (i.manufacturer ?? "").trim().toLowerCase() === "samsung") {
    out.push({
      id: "samsung-sleep",
      title: t("backup.heading.samsungMayPauseDosya"),
      detail: t("backup.description.samsungMayPauseDosyaAfterThreeDaysUnusedAddDosyaToNeverSleeping"),
      tone: "info",
      actionable: true,
      actionLabel: t("backup.action.openBatterySettings"),
    });
  }
  // No deep link into Low Power Mode exists for an app, so the row explains
  // and names the way out instead of pretending a tap would do it.
  if (ios && i.lowPowerMode) {
    out.push({
      id: "low-power-mode",
      title: t("backup.heading.lowPowerModeIsOn"),
      detail: t("backup.description.lowPowerModePausesBackgroundUploadsWeContinueWhenItIsOffOrThe"),
      tone: "info",
      actionable: false,
    });
  }
  if (ios && (i.icloudWaiting ?? 0) > 0) {
    out.push({
      id: "icloud-waiting",
      title: t("backup.heading.storedInICloud"),
      detail: t("backup.description.countPhotosAreStoredInICloudWeDownloadThemWhileYourIPhoneIs", { count: byteCount(i.icloudWaiting ?? 0) }),
      tone: "info",
      actionable: false,
    });
  }
  // Mid-run, the ring's status already reads "Paused - offline" / "Paused -
  // waiting for Wi-Fi" (see backupHoldReason), so neither is repeated here.
  if (i.network === "offline" && !i.runActive) {
    out.push({
      id: "offline",
      title: t("backup.heading.youReOffline"),
      detail: t("backup.description.backupResumesWhenAConnectionReturns"),
      tone: "info",
      actionable: false,
    });
  } else if (i.network === "waiting-for-wifi" && !i.runActive) {
    out.push({
      id: "waiting-for-wifi",
      title: t("backup.heading.waitingForWiFi"),
      detail: t("backup.description.automaticBackupPausesOnMobileDataChangeInBackupSettings"),
      tone: "info",
      actionable: true,
    });
  } else if (i.network === "cellular-data") {
    out.push({
      id: "cellular-data",
      title: t("backup.heading.wiFiIsOff"),
      detail: t("backup.description.backingUpNowWillUseMobileData"),
      tone: "warn",
      actionable: false,
    });
  }
  // The honest version of "it keeps going in the background": with files
  // left and no charger, the night's upload depends on the user plugging in.
  // `charging` null is a reading not yet taken, so the row stays off.
  if ((i.pending ?? 0) > 0 && i.charging === false) {
    const total = i.total;
    out.push({
      id: "plug-in-tonight",
      title: t("backup.heading.plugInTonight"),
      detail:
        total != null && total > 0
          ? t("backup.description.uploadedOfTotalUploadedPlugInTonightOnWiFiAndWeCarryOnWhile", {
              uploaded: byteCount(Math.min(i.uploaded ?? 0, total)),
              total: byteCount(total),
            })
          : t("backup.description.plugInTonightOnWiFiAndWeCarryOnWhileYouSleep"),
      tone: "info",
      actionable: false,
    });
  }
  // What is scheduled, never when it will run: both systems pick the time.
  if (ios && i.chargeWindowScheduled && (i.pending ?? 0) > 0) {
    out.push({
      id: "charge-window",
      title: t("backup.heading.setToContinueWhileCharging"),
      detail: t("backup.description.weAskedIosForTimeToBackUpWhileYourIPhoneIsCharging"),
      tone: "info",
      actionable: false,
    });
  }
  if (android && i.worker && (i.pending ?? 0) > 0) {
    out.push({
      id: "worker-schedule",
      title: t("backup.label.automaticBackup"),
      detail: t("backup.description.runsWhileChargingOnWiFiWhenAndroidAllowsIt", {
        charging: String(i.worker.charging),
        wifi: String(i.worker.wifi),
      }),
      tone: "info",
      actionable: false,
    });
  }
  return out;
}

/** A counted heading for the list; a single row needs none. */
export function attentionHeading(count: number, firstRun: boolean): string | null {
  if (count < 2) return null;
  return firstRun
    ? t("backup.label.countThingsBeforeTheFirstBackup", { count: byteCount(count) })
    : t("backup.label.countThingsNeedAttention", { count: byteCount(count) });
}
