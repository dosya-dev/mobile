import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useUploadBlock } from "@/upload/uploadBlock";
import { ensureI18n, onLocaleChange, t } from "@/lib/i18n";
import { getBackupHistory, type BackupRunRecord } from "./history";
import { countByStatus } from "./ledger";
import { useBackupRun } from "./runState";
import { DEFAULT_REMINDER_HOUR, resolveBackupDestinations, useBackupSettings } from "./settings";
import { BACKGROUND_WINDOW_KINDS, OVERNIGHT_WINDOW_KIND } from "./ui/backgroundRun";

/**
 * Two local notifications, both off until the user turns reminders on:
 *
 * - in the evening, "Plug in tonight", while files are left to back up;
 * - in the morning, how many files were backed up last night.
 *
 * Each is ONE scheduled notification for its next hour, replaced on every
 * sync, never a repeating one: a repeating reminder would go on asking for
 * the charger after the backup had finished, and the morning count is only
 * known once the night's runs are in. A phone that runs nothing for days
 * therefore gets one reminder, not one a day.
 */
export const EVENING_REMINDER_ID = "backup-evening-reminder";
export const NIGHT_SUMMARY_ID = "backup-night-summary";
const CHANNEL = "backup-reminders";

/** Local hour of the morning summary. */
export const SUMMARY_HOUR = 8;
/** How far before the summary "last night" begins: 18:00 the evening before. */
export const NIGHT_MS = 14 * 60 * 60 * 1000;

/** The next time the local clock reads `hour`:00, strictly after now. */
export function nextLocalHour(hour: number, nowMs: number): Date {
  const at = new Date(nowMs);
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= nowMs) at.setDate(at.getDate() + 1);
  return at;
}

/** Files that background runs and the overnight screen backed up in the night
 * before `summaryAt`. */
export function filesLastNight(history: ReadonlyArray<BackupRunRecord>, summaryAt: Date): number {
  const from = Math.floor((summaryAt.getTime() - NIGHT_MS) / 1000);
  const to = Math.floor(summaryAt.getTime() / 1000);
  let files = 0;
  for (const r of history) {
    if (!r.window_kind || (!BACKGROUND_WINDOW_KINDS.has(r.window_kind) && r.window_kind !== OVERNIGHT_WINDOW_KIND)) continue;
    if (r.at < from || r.at > to) continue;
    files += r.settled ?? r.uploaded;
  }
  return files;
}

async function setChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: t("backup.label.backupReminders"),
    importance: Notifications.AndroidImportance.DEFAULT,
  }).catch(() => {});
}

async function cancel(id: string): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
}

async function put(id: string, at: Date, title: string, body: string, url: string): Promise<void> {
  await cancel(id);
  await Notifications.scheduleNotificationAsync({
    identifier: id,
    content: { title, body, data: { url } },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: at,
      ...(Platform.OS === "android" ? { channelId: CHANNEL } : {}),
    },
  });
}

/** Files left across every destination, or null when there is none to ask about. */
async function filesLeft(): Promise<number | null> {
  const destinations = resolveBackupDestinations(useWorkspaceStore.getState().activeId, useBackupSettings.getState().settings);
  if (destinations.length === 0) return null;
  let left = 0;
  for (const id of destinations) {
    const c = await countByStatus(id);
    left += c.pending + c.queued;
  }
  return left;
}

async function sync(nowMs: number): Promise<void> {
  // A store that will not open says nothing about what the user chose: what
  // is scheduled stays as it is.
  if ((await useBackupSettings.getState().hydrate()) === "locked") return;
  const { reminderHour, autoBackup } = useBackupSettings.getState().settings;
  if (reminderHour == null || !(await Notifications.getPermissionsAsync()).granted) {
    await cancel(EVENING_REMINDER_ID);
    await cancel(NIGHT_SUMMARY_ID);
    return;
  }
  await ensureI18n(); // a background window has no React tree to load the language
  await setChannel();

  const left = await filesLeft();
  // Paused for a full plan or a lost permission: a charger would not help,
  // and the pause has its own alert.
  if (left === 0 || useUploadBlock.getState().reason) {
    await cancel(EVENING_REMINDER_ID);
  } else if (left !== null) {
    await put(
      EVENING_REMINDER_ID,
      nextLocalHour(reminderHour, nowMs),
      t("backup.heading.plugInTonight"),
      autoBackup
        ? t("backup.description.filesAreLeftToBackUpPlugInOnWiFiAndWeCarryOn")
        : // Nothing runs by itself: the overnight screen is what does the work.
          t("backup.description.filesAreLeftToBackUpPlugInOpenDosyaAndTapBackUpTonight"),
      autoBackup ? "/(tabs)/backup" : "/backup-overnight",
    );
  }

  const summaryAt = nextLocalHour(SUMMARY_HOUR, nowMs);
  const files = filesLastNight(await getBackupHistory(), summaryAt);
  if (files === 0) {
    await cancel(NIGHT_SUMMARY_ID);
  } else {
    await put(
      NIGHT_SUMMARY_ID,
      summaryAt,
      t("backup.heading.lastNightCountPluralOneFileOtherFilesBackedUp", { count: files }),
      t("backup.description.tapToOpenYourBackup"),
      "/(tabs)/backup",
    );
  }
}

let chain: Promise<void> = Promise.resolve();

/**
 * Brings both notifications in line with the settings, the ledger and the
 * run history. Safe from a background window; never throws. Syncs are run
 * one after the other, so an older one cannot put back what a newer one
 * took away.
 */
export function syncBackupReminders(nowMs?: number): Promise<void> {
  chain = chain.then(() => sync(nowMs ?? Date.now())).catch(() => {});
  return chain;
}

/**
 * The switch. On asks for the notification permission first: a reminder the
 * phone will not show must not read as on.
 */
export async function setRemindersOn(on: boolean): Promise<"on" | "off" | "denied"> {
  const store = useBackupSettings.getState();
  if (!on) {
    await store.update({ reminderHour: null });
    await syncBackupReminders();
    return "off";
  }
  // Android 13 shows its question only once a channel exists.
  await setChannel();
  const cur = await Notifications.getPermissionsAsync();
  const granted = cur.granted || (cur.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
  if (!granted) return "denied";
  await store.update({ reminderHour: DEFAULT_REMINDER_HOUR });
  await syncBackupReminders();
  return "on";
}

let started = false;
let unsubs: Array<() => void> = [];

/** Keeps the notifications current while the app is open. Idempotent. */
export function startBackupReminders(): void {
  if (started) return;
  started = true;
  unsubs.push(
    useBackupSettings.subscribe((s, prev) => {
      const a = s.settings;
      const b = prev.settings;
      if (a.reminderHour === b.reminderHour && a.autoBackup === b.autoBackup && a.destinationIds === b.destinationIds) return;
      void syncBackupReminders();
    }),
    useBackupRun.subscribe((s, prev) => {
      if (s.phase === "idle" && prev.phase !== "idle") void syncBackupReminders();
    }),
    onLocaleChange(() => { void syncBackupReminders(); }),
  );
  void syncBackupReminders();
}

// Test hook.
export function __resetBackupReminders(): void {
  for (const u of unsubs) u();
  unsubs = [];
  started = false;
  chain = Promise.resolve();
}
