import { mobileLogout } from "@/auth/api";
import { useAuthStore } from "@/auth/authStore";
import { apiRequest, ApiError, API_BASE_URL } from "@/api";
import type { Workspace } from "@/files/types";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { ensureDeviceId } from "@/lib/deviceId";
import { deleteItem, getItem, setItem } from "@/lib/keychain";
import { queryClient } from "@/lib/queryClient";
import { hydrateUploadBlock, useUploadBlock } from "@/upload/uploadBlock";
import {
  buildWorkerConfig, clearWorkerConfigSafe, isWorkerConfigSupported, setWorkerConfigSafe, workerSessionStateSafe, type WorkerSession,
} from "../../modules/dosya-backup-service";
import { deviceFolderName } from "./folders";
import { openHistory } from "./history";
import {
  androidLedgerPath, clearJsWindowRequest, getScanProgress, listUploadedUnpaired, markJsWindow, nativeUnavailableKey, openLedger, setExtState, JS_WINDOW_MAX_AGE_MS, WORKER_STATE_KEYS,
} from "./ledger";
import { resolveBackupDestinations, useBackupSettings, type BackupSettings } from "./settings";
import { getWatermark } from "./watermark";

/**
 * What Android's backup worker needs to run without JS: where to back up to,
 * under which rules, and a session of its own. The session is a child of the
 * app's (POST /api/auth/mobile/linked-session), for the reason the Files
 * location has one (src/filesProvider/link.ts): two holders of one refresh
 * token end up signing the user out. The worker renews it by itself; JS mints
 * another once the worker says that it has none.
 *
 * On iOS and on a binary whose worker always loads JS, nothing here does
 * anything. Nothing here may hold up a sign-in, a sign-out or a backup.
 */

/** The id of the worker's session on the server (not a credential), until it
 * has been ended there. */
const SESSION_KEY = "dosya.backup.workerSession";

/** After the server refused to mint one: it allows few of them, and the Files
 * location's come out of the same allowance. */
const REFUSED_MS = 15 * 60_000;
/** A server that does not know the purpose will not learn it in minutes. */
const UNSUPPORTED_MS = 24 * 60 * 60_000;

/**
 * `linked`: the worker can run without JS. `cleared`: it is to leave its runs
 * to JS. `unknown`: something could not be read or asked just now. After that
 * the worker may have a config without a session, and then loads JS every run.
 * `unavailable`: no such worker here.
 */
export type WorkerLinkOutcome = "linked" | "cleared" | "unknown" | "unavailable";

/** Raised by a sign-out, which does not wait for a sync that is out on the
 * network: that one must leave nothing behind when it returns. */
let generation = 0;
let tail: Promise<unknown> = Promise.resolve();
let mintAgainAt = 0;

/** Brings the worker's config in line with the settings, the workspace and
 * the account. One at a time, in the order asked. Never rejects. */
export function syncWorkerLink(): Promise<WorkerLinkOutcome> {
  const mine = generation;
  const next = tail.then(() => syncOnce(mine)).catch((): WorkerLinkOutcome => "unknown");
  tail = next;
  return next;
}

async function syncOnce(mine: number): Promise<WorkerLinkOutcome> {
  const signedOut = (): boolean => mine !== generation;
  if (!isWorkerConfigSupported()) return "unavailable";
  if (signedOut()) return "unknown";
  const auth = await useAuthStore.getState().hydrateForBackground();
  if (auth === "locked" || signedOut()) return "unknown";
  if (auth === "none") return await clear();
  // Settings and a workspace that could not be read say nothing about the choice.
  if ((await useBackupSettings.getState().hydrate()) === "locked") return "unknown";
  const workspaces = useWorkspaceStore.getState();
  if (!workspaces.hydrated && !workspaces.activeId) await workspaces.hydrate();
  const settings = useBackupSettings.getState().settings;
  // Originals are offered for deletion only by the JS that finished them: the
  // worker's rows do not say whose they are, nor whether a photo's motion half
  // is still to be taken from it. With that setting on, every run is JS's.
  if (!settings.autoBackup || settings.deleteAfterBackup) return await end();

  // Nothing is backed up automatically until the user has dealt with the
  // reason; the worker knows nothing of it and would go on failing photos.
  await hydrateUploadBlock();
  // Until a first run has worked out the camera albums the filters say "every
  // album", which is not what the user is told.
  if (useUploadBlock.getState().reason || !settings.albumDefaultsApplied) return await clear();

  const userId = useAuthStore.getState().user?.id ?? null;
  if (!userId) return "unknown";
  // The worker creates no table: they have to be there before its first run.
  await openLedger();
  await openHistory();
  const config = buildWorkerConfig({
    apiBaseUrl: API_BASE_URL,
    destinations: resolveBackupDestinations(useWorkspaceStore.getState().activeId, settings).map((id) => ({ id, name: workspaceName(id) })),
    deviceFolderName: await deviceFolderName(),
    ledgerPath: androidLedgerPath(),
    filters: settings.filters,
    session: null,
    userId,
    deviceId: await ensureDeviceId(),
    wifiOnly: settings.wifiOnly,
    chargingOnly: settings.chargingOnly,
    minBatteryPercent: settings.minBatteryPercent,
  });
  if (signedOut()) return "unknown";
  if (!config) return await end();

  const store = async (session: WorkerSession | null): Promise<boolean> => {
    const stored = await setWorkerConfigSafe({ ...config, session });
    if (!signedOut()) return stored;
    await clearWorkerConfigSafe();
    return false;
  };
  // Without a session first: that keeps the one it has, unless it is another
  // account's, and only then can the worker say whether it has one.
  if (!(await store(null))) return "unknown";
  const state = await workerSessionStateSafe();
  if (!state) return "unknown";
  if (state.present) return "linked";
  if (Date.now() < mintAgainAt || signedOut()) return "unknown";
  const session = await mint();
  if (signedOut() || useAuthStore.getState().user?.id !== userId) {
    await mobileLogout(session.refresh).catch(() => {});
    return "unknown";
  }
  return (await store(session)) ? "linked" : "unknown";
}

/** Only for the run history. A name nobody has loaded yet is not worth a
 * request. */
function workspaceName(id: string): string {
  return queryClient.getQueryData<Workspace[]>(["workspaces"])?.find((w) => w.id === id)?.name ?? "";
}

/** A new session for the worker. The server ends the one before it. */
async function mint(): Promise<WorkerSession> {
  let res: { access_token: string; refresh_token: string; session_id?: string };
  try {
    res = await apiRequest<typeof res>("/api/auth/mobile/linked-session", { method: "POST", body: { purpose: "backup" } });
  } catch (e) {
    if (e instanceof ApiError && e.status >= 400) mintAgainAt = Date.now() + (e.status === 400 ? UNSUPPORTED_MS : REFUSED_MS);
    throw e;
  }
  // Without it the session is not ended with backup off, but with the app's.
  if (res.session_id) await setItem(SESSION_KEY, res.session_id).catch(() => {});
  return { access: res.access_token, refresh: res.refresh_token };
}

async function clear(): Promise<WorkerLinkOutcome> {
  return (await clearWorkerConfigSafe()) ? "cleared" : "unknown";
}

/** The config goes, and so does the session on the server. */
async function end(): Promise<WorkerLinkOutcome> {
  const outcome = await clear();
  if (outcome !== "cleared") return outcome;
  const id = await getItem(SESSION_KEY);
  if (!id) return outcome;
  try {
    await apiRequest(`/api/me/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (e) {
    // Over already is what was wanted. Anything else is tried again by the
    // next sync, and the session ends with the app's in any case.
    if (!(e instanceof ApiError && e.status === 404)) return outcome;
  }
  await deleteItem(SESSION_KEY);
  return outcome;
}

/**
 * Sign-out and account purge: the worker stops and forgets the account. Does
 * not wait for a sync in progress. The server ends the worker's session
 * together with the app's. Never rejects.
 */
export async function forgetWorkerLink(): Promise<void> {
  generation += 1;
  mintAgainAt = 0;
  await clearWorkerConfigSafe();
  await deleteItem(SESSION_KEY).catch(() => {});
}

/** What the config depends on, in one comparable value. */
function inputsOf(s: BackupSettings, activeId: string | null, blocked: boolean): string {
  return JSON.stringify([
    s.autoBackup, s.deleteAfterBackup, s.wifiOnly, s.chargingOnly, s.minBatteryPercent, s.filters, s.albumDefaultsApplied, resolveBackupDestinations(activeId, s), blocked,
  ]);
}

/** Syncs when something the config depends on changes. For the signed-in
 * session; returns the stop. */
export function watchWorkerLink(): () => void {
  const current = (): string => inputsOf(useBackupSettings.getState().settings, useWorkspaceStore.getState().activeId, !!useUploadBlock.getState().reason);
  let last = current();
  let blocked = !!useUploadBlock.getState().reason;
  const check = (): void => {
    const wasBlocked = blocked;
    blocked = !!useUploadBlock.getState().reason;
    if (wasBlocked && !blocked) void letWorkerTryAgain();
    if (!useBackupSettings.getState().hydrated) return;
    const now = current();
    if (now === last) return;
    last = now;
    void syncWorkerLink();
  };
  const offs = [useBackupSettings.subscribe(check), useWorkspaceStore.subscribe(check), useUploadBlock.subscribe(check)];
  return () => { for (const off of offs) off(); };
}

/** The worker leaves a workspace that refused uploads to JS for a day. Once the
 * reason is dealt with, that day is over. Never rejects. */
async function letWorkerTryAgain(): Promise<void> {
  try {
    if (!isWorkerConfigSupported()) return;
    for (const id of resolveBackupDestinations(useWorkspaceStore.getState().activeId, useBackupSettings.getState().settings)) {
      await setExtState(nativeUnavailableKey(id), null);
    }
  } catch {
    // It ends by itself.
  }
}

/**
 * At the end of a worker window that did its work: what the worker asked for
 * has been looked at, and it may go on without JS until the next full look
 * through the library is due. Not while something is left that only JS can go
 * on with: such a look, or the videos of Motion Photos. A window that did not
 * do its work, or was killed in it, leaves the request as it was. Never
 * rejects.
 */
export async function workerWindowEnded(): Promise<void> {
  try {
    if (!isWorkerConfigSupported()) return;
    const now = Date.now();
    const destinations = resolveBackupDestinations(useWorkspaceStore.getState().activeId, useBackupSettings.getState().settings);
    let since = now;
    let unfinished = false;
    for (const id of destinations) {
      const lookedAt = ((await getWatermark(id))?.lastFullScanAt ?? 0) * 1000;
      // One that is overdue all the same (no access to the library) is no
      // reason to load JS for every run.
      if (now - lookedAt < JS_WINDOW_MAX_AGE_MS) since = Math.min(since, lookedAt);
      unfinished ||= (await getScanProgress(id)) !== null || (await listUploadedUnpaired(id, 1, { stillsOnly: true })).length > 0;
    }
    if (unfinished) await setExtState(WORKER_STATE_KEYS.jsRequested, "1");
    else await clearJsWindowRequest();
    await markJsWindow(since);
  } catch {
    // The worker then loads JS again, as it did before.
  }
}

/** Test hook: a fresh process. */
export function __resetWorkerLink(): void {
  generation = 0;
  tail = Promise.resolve();
  mintAgainAt = 0;
}
