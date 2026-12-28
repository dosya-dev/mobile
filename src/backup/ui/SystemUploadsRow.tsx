import { Linking } from "react-native";
import { SettingsRow } from "@/ui/SettingsRow";
import { useT } from "@/lib/i18n";
import { useBackupSettings } from "@/backup/settings";
import { offForWifiOnly, systemUploadsNeedFullAccess, systemUploadsRunning, useSystemUploads } from "./systemUploads";

/**
 * Backup settings: whether iOS uploads on its own. It follows automatic
 * backup and the server's answer, so the switch only reports; with partial
 * library access the row leads to the one thing the user can change. Absent
 * on a phone or a build that cannot do it.
 */
export function SystemUploadsRow({ border }: { border?: boolean }) {
  const t = useT();
  const { uploads } = useSystemUploads();
  const gate = useBackupSettings((s) => s.settings);
  if (!uploads.available) return null;

  if (systemUploadsNeedFullAccess(uploads, gate)) {
    return (
      <SettingsRow
        testID="backup-system-uploads"
        label={t("backup.label.backgroundUploadsByIos")}
        description={t("backup.description.backgroundUploadsNeedAccessToYourWholeLibraryRightNowWeOnlySeeThe")}
        border={border}
        onPress={() => { void Linking.openSettings(); }}
      />
    );
  }
  // Never asked is not a no: only an answer reads as "not available".
  const refused = !gate.hostUpload.enabled && gate.hostUpload.checkedAt != null;
  return (
    <SettingsRow
      testID="backup-system-uploads"
      label={t("backup.label.backgroundUploadsByIos")}
      description={
        refused
          ? t("backup.description.notAvailableForThisWorkspaceYet")
          : gate.autoBackup && gate.chargingOnly
            ? t("backup.description.offWhileSettingIsOn", { setting: t("backup.label.onlyWhileCharging") })
            : gate.autoBackup && offForWifiOnly(uploads, gate)
              ? t("backup.description.offWhileSettingIsOn", { setting: t("backup.label.wiFiOnly") })
              : t("backup.description.iosSchedulesTheseUploadsItselfMostHappenWhileChargingOnWiFi")
      }
      border={border}
      toggle={{
        testID: "backup-system-uploads-switch",
        value: systemUploadsRunning(uploads, gate),
        disabled: true,
        onValueChange: () => {},
      }}
    />
  );
}
