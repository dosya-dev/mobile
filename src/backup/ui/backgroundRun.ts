import type { BackupRunRecord } from "@/backup/history";
import { formatDateWith } from "@/lib/format-locale";
import { t } from "@/lib/i18n";

/**
 * The run windows the OS gave while the app was not in front. "launch" and
 * "foreground" are the user opening the app; a run without a kind was
 * written by a build that did not record one and is not claimed as
 * background work.
 */
export const BACKGROUND_WINDOW_KINDS: ReadonlySet<string> = new Set(["relaunch", "processing", "charge", "refresh", "worker"]);

/** The overnight screen's own row in the run history. Not a background run: the
 * app was open. */
export const OVERNIGHT_WINDOW_KIND = "overnight";

/** How far back "tonight" reaches: the last 24 hours. */
export const TONIGHT_MS = 24 * 60 * 60 * 1000;

export interface BackgroundRun {
  /** Unix seconds. */
  at: number;
  /** Files that finished in that window. */
  files: number;
}

/** Wakes that looked at nothing (a lock, a policy hold, a run already going).
 * They must not hide the run that did the work before them. */
function lookedAtNothing(r: BackupRunRecord, files: number): boolean {
  return files === 0 && (r.outcome === "coalesced" || !!r.outcome?.startsWith("skipped"));
}

/**
 * The newest background run inside the last 24 hours, or null. `history` is
 * newest first (getBackupHistory); `at` is in unix seconds like the rows.
 */
export function lastBackgroundRun(history: ReadonlyArray<BackupRunRecord>, nowMs = Date.now()): BackgroundRun | null {
  const floor = Math.floor((nowMs - TONIGHT_MS) / 1000);
  for (const r of history) {
    if (!r.window_kind || !BACKGROUND_WINDOW_KINDS.has(r.window_kind)) continue;
    if (r.at < floor) return null;
    const files = r.settled ?? r.uploaded;
    if (lookedAtNothing(r, files)) continue;
    return { at: r.at, files };
  }
  return null;
}

/**
 * The one line under the figures about background work: what the last
 * window did, or that none has happened yet. Replaces a standing claim that
 * the upload was going on in the background, which no reading supported.
 */
export function backgroundRunLine(run: BackgroundRun | null): string {
  if (!run) return t("backup.label.noBackgroundRunYetTonight");
  return t("backup.label.lastBackgroundRunTimeCountFiles", {
    time: formatDateWith(run.at, { hour: "numeric", minute: "2-digit" }),
    count: run.files,
  });
}
