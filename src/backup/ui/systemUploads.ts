import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { byteCount } from "@/lib/format-locale";
import { t } from "@/lib/i18n";
import { readHostUploadState } from "@/backup/hostUpload";
import type { ExtensionProgress } from "@/backup/ledger";
import { isPhotoAccessLimited } from "@/backup/scanner";
import { useBackupSettings, type BackupSettings } from "@/backup/settings";
import { photosUploadExtensionAvailableSafe, photosUploadExtensionStaysOnWifiSafe } from "../../../modules/dosya-background-upload";

/** What the phone says about the uploads iOS makes on its own. */
export interface SystemUploads {
  /** iOS 26.1 or later, in a build that carries the extension. */
  available: boolean;
  /** The photo library has it switched on. */
  enabled: boolean;
  /** The app sees part of the library only, which iOS does not accept for this. */
  limited: boolean;
  /** iOS keeps these uploads to Wi-Fi when asked to. */
  staysOnWifi: boolean;
  progress: ExtensionProgress | null;
}

export const NO_SYSTEM_UPLOADS: SystemUploads = { available: false, enabled: false, limited: false, staysOnWifi: false, progress: null };

/** Turning it on takes a server answer and a native call, so what follows a
 * switch is read once more after this long. */
const SETTLE_MS = 3000;

export async function readSystemUploads(): Promise<SystemUploads> {
  try {
    if (!photosUploadExtensionAvailableSafe()) return NO_SYSTEM_UPLOADS;
    const [state, limited] = await Promise.all([readHostUploadState(), isPhotoAccessLimited()]);
    return { available: true, enabled: state?.enabled === true, limited, staysOnWifi: photosUploadExtensionStaysOnWifiSafe(), progress: state };
  } catch {
    return NO_SYSTEM_UPLOADS;
  }
}

type Gate = Pick<BackupSettings, "autoBackup" | "chargingOnly" | "wifiOnly" | "hostUpload">;

/** The settings and the server both say yes. iOS picks the time itself and
 * knows no "only while charging", so that switch rules these uploads out. */
function wanted(s: SystemUploads, gate: Gate): boolean {
  return gate.autoBackup && !gate.chargingOnly && !offForWifiOnly(s, gate) && gate.hostUpload.enabled;
}

/** Wi-Fi only is on, and this iOS or this build cannot hold them to it. */
export function offForWifiOnly(s: SystemUploads, gate: Pick<Gate, "wifiOnly">): boolean {
  return gate.wifiOnly && !s.staysOnWifi;
}

/** iOS has these uploads right now. A run that stopped on a refused token or
 * a disabled workspace is not one, whatever the photo library's switch says. */
export function systemUploadsRunning(s: SystemUploads, gate: Gate): boolean {
  return s.available && s.enabled && !s.limited && wanted(s, gate) && !s.progress?.stoppedReason;
}

/** Only partial library access is in the way. Not raised where the server does
 * not offer these uploads: the access would buy nothing. */
export function systemUploadsNeedFullAccess(s: SystemUploads, gate: Gate): boolean {
  return s.available && s.limited && wanted(s, gate);
}

/** What iOS has done, from the ledger; null when it could not be read. */
export function systemUploadsLine(p: ExtensionProgress | null): string | null {
  if (!p) return null;
  const queued = p.queued ?? 0;
  if (p.lastRunAt == null && p.completed24h === 0 && queued === 0) return t("backup.status.noUploadsByIosYet");
  const sent = t("backup.label.uploadedInTheLast24HoursCount", { count: byteCount(p.completed24h) });
  return queued > 0 ? `${sent} · ${t("backup.label.handedToIosCount", { count: byteCount(queued) })}` : sent;
}

/** The reading, kept current: on mount, when the app comes back (the user may
 * have changed the access in Settings) and when a setting it depends on moves. */
export function useSystemUploads(): { uploads: SystemUploads; reload: () => Promise<void> } {
  const [uploads, setUploads] = useState<SystemUploads>(NO_SYSTEM_UPLOADS);
  const autoBackup = useBackupSettings((s) => s.settings.autoBackup);
  const chargingOnly = useBackupSettings((s) => s.settings.chargingOnly);
  const wifiOnly = useBackupSettings((s) => s.settings.wifiOnly);
  const offered = useBackupSettings((s) => s.settings.hostUpload.enabled);
  const alive = useRef(true);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    const next = await readSystemUploads();
    if (alive.current && mine === seq.current) setUploads(next);
  }, []);

  useEffect(() => {
    alive.current = true;
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") void reload(); });
    return () => {
      alive.current = false;
      sub.remove();
    };
  }, [reload]);

  useEffect(() => {
    void reload();
    const timer = setTimeout(() => { void reload(); }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [reload, autoBackup, chargingOnly, wifiOnly, offered]);

  return { uploads, reload };
}
