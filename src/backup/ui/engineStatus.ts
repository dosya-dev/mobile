import type { BackupPhase } from "@/backup/runState";
import { t } from "@/lib/i18n";
import type { MessageKey } from "@/i18n/keys";

export type EngineStatus =
  | "scanning"
  | "resuming"
  | "backing-up"
  | "cooling"
  | "holding"
  | "paused"
  | "stopped"
  | "waiting"
  | "protected"
  | "ready";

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
  /**
   * What is still left, from the ledger and the library count-down. The tick
   * only shows when every one of these is zero: "Protected" with files still
   * to send was the single most misleading word on the screen. Callers that
   * do not know pass nothing and keep the old reading.
   */
  pending?: number;
  queued?: number;
  /** Pending rows held for a reason (Wi-Fi, charger, an expired link, a busy
   * server). With nothing moving they are the status the screen shows. */
  waiting?: number;
}): EngineStatus {
  if (i.coolingDown && (i.phase !== "idle" || i.hasActiveUploads)) return "cooling";
  if (i.holdReason && (i.phase !== "idle" || i.hasActiveUploads)) return "holding";
  if (i.phase === "scanning") return i.resuming ? "resuming" : "scanning";
  if (i.hasActiveUploads) return "backing-up";
  if (i.blocked) return "paused";
  if (i.stoppedWithPending) return "stopped";
  if ((i.waiting ?? 0) > 0) return "waiting";
  const left = (i.pending ?? 0) + (i.queued ?? 0);
  return i.autoBackup && !i.unverified && left === 0 ? "protected" : "ready";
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
  waiting: "backup.status.waiting",
  protected: "backup.status.protected",
  ready: "backup.status.ready",
};

const HOLD_KEYS: Record<string, MessageKey> = {
  offline: "backup.status.pausedOffline",
  "waiting for Wi-Fi": "backup.status.pausedWaitingForWiFi",
  "waiting for charger": "backup.status.pausedWaitingForCharger",
};

/**
 * The sentence for a waiting reason, by the short code the ledger stores
 * (`waiting_reason`, written from classifyOutcome's reason) or the policy
 * hold the screen computes. Every code the transport can write maps to one
 * of four sentences; a code this table does not know shows as plain
 * "Waiting", never raw.
 */
const WAITING_REASON_KEYS: Record<string, MessageKey> = {
  // Policy holds (backupHoldReason's words).
  "waiting for Wi-Fi": "backup.heading.waitingForWiFi",
  "waiting-for-wifi": "backup.heading.waitingForWiFi",
  "waiting for charger": "backup.status.waitingForTheCharger",
  "waiting-for-charge": "backup.status.waitingForTheCharger",
  // Upload link ran out before the job was sent.
  expired_link: "backup.status.uploadLinkExpiredWeWillAskDosyaSServersForANewOne",
  // The server asked for a moment.
  busy: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  server_error: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  writes_paused: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  refusal: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  not_started: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  race: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  reopen: "backup.status.pausedByDosyaSServersForAMomentRetrying",
  not_uploaded: "backup.status.pausedByDosyaSServersForAMomentRetrying",
};

/** The words for a waiting reason code; null for a code with no sentence. */
export function waitingReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const key = WAITING_REASON_KEYS[reason];
  return key ? t(key) : null;
}

/** The one status word the screen shows; a hold or a wait names what it waits for. */
export function engineLabel(status: EngineStatus, holdReason?: string | null, waitingReason?: string | null): string {
  if (status === "holding" && holdReason) {
    const key = HOLD_KEYS[holdReason];
    // An unknown code is never shown raw: the generic "Paused" stands for it.
    return t(key ?? LABEL_KEYS.holding);
  }
  if (status === "waiting") {
    return waitingReasonLabel(waitingReason) ?? t(LABEL_KEYS.waiting);
  }
  return t(LABEL_KEYS[status]);
}
