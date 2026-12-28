import { Platform } from "react-native";
import type { BackupSettings } from "@/backup/settings";
import { scheduleChargeWindowSafe } from "../../../modules/dosya-background-upload";
import { isBackupWorkerAvailable } from "../../../modules/dosya-backup-service";

/** What the phone's scheduler holds for us, as far as we can tell. */
export interface AutomaticSchedule {
  /** iOS accepted our request for time on the charger. */
  chargeWindow: boolean;
  /** Android: what the backup worker waits for. Null when this build has no worker. */
  worker: { charging: boolean; wifi: boolean } | null;
}

export const NO_SCHEDULE: AutomaticSchedule = { chargeWindow: false, worker: null };

/**
 * Asking is how iOS tells us: the request is idempotent and answers whether
 * the system took it, so the status line is only ever drawn from a yes.
 * Nothing is asked for while automatic backup is off or nothing is left.
 */
export async function readAutomaticSchedule(
  settings: Pick<BackupSettings, "autoBackup" | "chargingOnly" | "androidWorkerConstraints">,
  pending: number,
): Promise<AutomaticSchedule> {
  if (!settings.autoBackup || pending <= 0) return NO_SCHEDULE;
  try {
    if (Platform.OS === "ios") return { chargeWindow: await scheduleChargeWindowSafe(), worker: null };
    if (Platform.OS === "android" && isBackupWorkerAvailable()) {
      const c = settings.androidWorkerConstraints;
      return {
        chargeWindow: false,
        worker: { charging: c.requiresCharging || settings.chargingOnly, wifi: c.requiresUnmetered },
      };
    }
  } catch {
    // A binary without the scheduler says nothing.
  }
  return NO_SCHEDULE;
}
