import { useState } from "react";
import { SettingsRow } from "@/ui/SettingsRow";
import { toast } from "@/ui/toast";
import { formatDateWith } from "@/lib/format-locale";
import { useT } from "@/lib/i18n";
import { DEFAULT_REMINDER_HOUR, useBackupSettings } from "@/backup/settings";
import { nextLocalHour, setRemindersOn, SUMMARY_HOUR } from "@/backup/reminders";

const clock = (hour: number) =>
  formatDateWith(Math.floor(nextLocalHour(hour, Date.now()).getTime() / 1000), { hour: "numeric", minute: "2-digit" });

/** The reminders switch: the evening "plug in" note and the morning summary, together. */
export function RemindersRow({ border }: { border?: boolean }) {
  const t = useT();
  const hour = useBackupSettings((s) => s.settings.reminderHour);
  const [busy, setBusy] = useState(false);

  const onChange = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if ((await setRemindersOn(on)) === "denied") {
        toast(t("backup.error.notificationsAreOffForDosyaTurnThemOnInYourPhoneSSettings"), "error");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : t("sync.error.unknownError"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsRow
      testID="backup-reminders-row"
      label={t("backup.label.backupReminders")}
      description={t("backup.description.atEveningWhileFilesAreLeftAndASummaryOfTheNightAtMorning", {
        evening: clock(hour ?? DEFAULT_REMINDER_HOUR),
        morning: clock(SUMMARY_HOUR),
      })}
      border={border}
      toggle={{ testID: "backup-reminders", value: hour != null, onValueChange: (v) => { void onChange(v); } }}
    />
  );
}
