import { Platform } from "react-native";
import * as Application from "expo-application";
import { apiRequest, ApiError } from "@/api";
import { useAnalyticsConsent } from "@/analytics/analytics";
import { decideChainRetirement } from "./chainRetirement";
import { readChainRetirementInput } from "./extensionStats";
import { nativeRunsSinceWindow, recordBackupRun } from "./history";
import type { NativePassReport } from "../../modules/dosya-backup-service";

/**
 * What one background wake managed, as counts. Written to the run history
 * (the dashboard's "Last background run" line) and, when the person shares
 * usage data, sent to dosya's servers so the closed-app behaviour of each
 * platform can be measured across installs. Never a file name, never an id.
 */
export type WindowKind = "relaunch" | "processing" | "worker" | "launch" | "foreground" | "charge" | "refresh"
  /** Not a wake of ours: a day of the photo library's upload extension, which
   * iOS runs without the app. */
  | "extension";

export interface WakeReport {
  /** How the process was woken. */
  windowKind: WindowKind;
  /** How long the window was expected to last, in ms; null when unbounded. */
  windowMs?: number | null;
  /** Finished jobs recorded with the server. */
  settled?: number;
  /** Rows the planner looked at. */
  planned?: number;
  /** Jobs handed to the system or the in-process pump. */
  queued?: number;
  /** Time spent exporting from the library, in ms. */
  stagingMs?: number | null;
  /** How the wake ended, one short word: ran, skipped-locked, deadline, failed... */
  outcome: string;
  /** What started an Android worker: periodic, media or boot. Sent as part of
   * the outcome word; the run history keeps the outcome as it is. */
  source?: string;
  /** What Android's worker had done by itself before it opened this window.
   * Not part of the counts above. Sent together with its runs since the
   * window before, which loaded no JS that could have told of them. Not kept:
   * the worker writes a line of its own into the run history. */
  nativePass?: NativePassReport | null;
  /** The workspace the dashboard line is about; counts only otherwise. */
  workspaceName?: string | null;
  /** When it happened, in Unix seconds; now when not given. */
  at?: number;
  /** False leaves it out of the run history: there was no run to show. */
  history?: boolean;
}

/** Remote reporting is behind the person's usage-data choice (Settings). */
export const TELEMETRY_REMOTE = true;
export const TELEMETRY_PATH = "/api/backup/telemetry";
/** A server without the route answers 404; ask again after this long. */
export const TELEMETRY_DISABLED_MS = 24 * 60 * 60 * 1000;
/** The server takes no longer time than a day. */
const DAY_MS = 24 * 60 * 60 * 1000;

let remoteDisabledUntil = 0;
let now: () => number = () => Date.now();

/** Records a wake locally and, when allowed, reports it. Never rejects. */
export async function reportWake(report: WakeReport): Promise<void> {
  const at = report.at ?? Math.floor(now() / 1000);
  // Before this window has a row of its own.
  const alone = report.windowKind === "worker" ? await nativeRunsSinceWindow().catch(() => null) : null;
  try {
    if (report.history !== false) await recordBackupRun({
      workspace_name: report.workspaceName ?? null,
      uploaded: 0,
      deduped: 0,
      skipped_large: 0,
      failed: 0,
      at,
      platform: Platform.OS,
      window_kind: report.windowKind,
      window_ms: report.windowMs ?? null,
      settled: report.settled ?? null,
      planned: report.planned ?? null,
      queued: report.queued ?? null,
      staging_ms: report.stagingMs ?? null,
      outcome: report.outcome,
    });
  } catch {
    // A history row is a nicety; the wake itself is what matters.
  }
  if (!telemetryRemoteAllowed()) return;
  // The pass before this window has a row as well, unless it could not be written.
  const pass = report.nativePass;
  const week = report.windowKind === "extension" ? await extensionWeek() : {};
  sendRemote({
    ...report,
    nativePass: alone
      ? { waited: 0, discovered: 0, ...pass, uploaded: alone.uploaded, deduped: alone.deduped, failed: alone.failed, ms: Math.min(alone.ms, DAY_MS) }
      : pass,
  }, at, week);
}

/** What a day of the extension is sent with: its week beside the app's, and
 * whether the relaunch chain rests on it. Left out where it cannot be read. */
interface ExtensionWeek { chain_retired?: boolean; extension_7d?: number; chain_7d?: number }

async function extensionWeek(): Promise<ExtensionWeek> {
  try {
    const input = await readChainRetirementInput();
    if (!input) return {};
    return {
      chain_retired: decideChainRetirement(input).retire,
      extension_7d: count(input.extensionCompletedLast7d),
      chain_7d: count(input.chainCompletedLast7d),
    };
  } catch {
    return {};
  }
}

/** Whether a report may leave the phone right now. */
export function telemetryRemoteAllowed(): boolean {
  if (!TELEMETRY_REMOTE) return false;
  if (useAnalyticsConsent.getState().consent !== "granted") return false;
  return now() >= remoteDisabledUntil;
}

/** The server takes whole non-negative numbers only; nothing to say is 0. */
function count(n: number | null | undefined): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** The server takes one lowercase word (`^[a-z][a-z0-9_]{0,31}$`). */
export function telemetryWord(s: string): string {
  const w = s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 32);
  return w || "unknown";
}

/** The native build number, 0 where there is no native binary (jest, web). */
function appBuild(): number {
  const n = Number.parseInt(Application.nativeBuildVersion ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function sendRemote(report: WakeReport, at: number, week: ExtensionWeek): void {
  const native = report.nativePass;
  // Fire and forget: a wake has seconds, and nothing waits on the answer.
  void apiRequest<unknown>(TELEMETRY_PATH, {
    method: "POST",
    body: {
      platform: Platform.OS,
      window_kind: telemetryWord(report.windowKind),
      window_ms: count(report.windowMs),
      settled: count(report.settled),
      planned: count(report.planned),
      queued: count(report.queued),
      staging_ms: count(report.stagingMs),
      outcome: telemetryWord(report.source ? `${report.outcome}_${report.source}` : report.outcome),
      app_build: appBuild(),
      at,
      ...(native ? {
        native_pass: {
          uploaded: count(native.uploaded),
          deduped: count(native.deduped),
          failed: count(native.failed),
          waited: count(native.waited),
          discovered: count(native.discovered),
          ms: count(native.ms),
        },
      } : {}),
      ...week,
    },
  }).catch((e: unknown) => {
    // The server does not have the route (yet): stop asking for a day.
    if (e instanceof ApiError && e.status === 404) remoteDisabledUntil = now() + TELEMETRY_DISABLED_MS;
  });
}

/** Test hook: a clock, and a clean "not disabled" state. */
export function __resetTelemetry(clock?: () => number): void {
  remoteDisabledUntil = 0;
  now = clock ?? (() => Date.now());
}
