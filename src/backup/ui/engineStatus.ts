import type { BackupPhase } from "@/backup/runState";
import { t } from "@/lib/i18n";
import type { MessageKey } from "@/i18n/keys";

export type EngineStatus = "scanning" | "resuming" | "backing-up" | "cooling" | "holding" | "paused" | "stopped" | "protected" | "ready";

export function deriveEngineStatus(i: {
  phase: BackupPhase;
  hasActiveUploads: boolean;
  blocked: boolean;
  autoBackup: boolean;
  /** Uploads paused by thermal pacing (device too hot); resumes automatically. */
  coolingDown?: boolean;
  /** Uploads held by the network/charger policy mid-run; resumes automatically. */
  holdReason?: string | null;
  /**
   * The user stopped a run and files are still left. Without this a stopped
   * run fell through to "Protected", tick and all, with files still pending -
   * which read as "finished" or as something having broken.
   */
  stoppedWithPending?: boolean;
  /**
   * This run continues one the user stopped. Its first seconds are the same
   * check for what is left as any run's, but "Scanning" after "Stopped" read
   * as starting over from nothing.
   */
  resuming?: boolean;
  /**
   * No pass has run since sign-in (a sign-out wipes the ledger and the
   * last-run time). "Protected" there was a claim nothing had checked, so it
   * reads as ready.
   */
  unverified?: boolean;
}): EngineStatus {
  if (i.coolingDown && (i.phase !== "idle" || i.hasActiveUploads)) return "cooling";
  if (i.holdReason && (i.phase !== "idle" || i.hasActiveUploads)) return "holding";
  if (i.phase === "scanning") return i.resuming ? "resuming" : "scanning";
  if (i.hasActiveUploads) return "backing-up";
  if (i.blocked) return "paused";
  if (i.stoppedWithPending) return "stopped";
  return i.autoBackup && !i.unverified ? "protected" : "ready";
}

// Keys, not text: the words are produced at render, in the current language.
const LABEL_KEYS: Record<EngineStatus, MessageKey> = {
  scanning: "backup.status.scanning",
  resuming: "backup.status.resuming",
  cooling: "backup.status.coolingDown",
  holding: "common.status.paused",
  "backing-up": "common.status.backingUp",
  paused: "common.status.paused",
  stopped: "backup.label.stopped",
  protected: "backup.status.protected",
  ready: "backup.status.ready",
};

const HOLD_KEYS: Record<string, MessageKey> = {
  offline: "backup.status.pausedOffline",
  "waiting for Wi-Fi": "backup.status.pausedWaitingForWiFi",
  "waiting for charger": "backup.status.pausedWaitingForCharger",
};

/** The one status word the screen shows; a hold names what it waits for. */
export function engineLabel(status: EngineStatus, holdReason?: string | null): string {
  if (status === "holding" && holdReason) {
    const key = HOLD_KEYS[holdReason];
    // An unknown code is never shown raw: the generic "Paused" stands for it.
    return t(key ?? LABEL_KEYS.holding);
  }
  return t(LABEL_KEYS[status]);
}
