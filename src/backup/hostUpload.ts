import * as SecureStore from "expo-secure-store";
import { useWorkspaceStore } from "@/files/workspaceStore";
import {
  clearHostCredentialsSafe, photosUploadExtensionAvailableSafe, photosUploadExtensionStateSafe, photosUploadExtensionStaysOnWifiSafe,
  setPhotosUploadExtensionEnabledSafe, writeHostCredentialsSafe,
} from "../../modules/dosya-background-upload";
import { deviceFolderName } from "./folders";
import { createHostToken, DEFAULT_HOST_MAX_BYTES, getHostStatus, HOST_UPLOAD_BASE_URL, HostUploadDisabledError, revokeHostToken } from "./hostApi";
import { EXT_STATE_KEYS, getExtensionProgress, isLedgerShared, releaseLeases, setExtState, type ExtensionProgress } from "./ledger";
import { hasPhotoAccess, isPhotoAccessLimited } from "./scanner";
import { resolveBackupDestinations, useBackupSettings, type BackupSettings } from "./settings";
import { reportWake } from "./telemetry";

/**
 * Whether iOS uploads new photos on its own, through the photo library's
 * upload extension, and what that needs: a switch in the photo library, and a
 * file with a token of its own in the app group container. The chain of
 * background sessions runs beside it either way.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long the server's answer about a workspace is good for. */
export const HOST_STATUS_TTL_MS = DAY_MS;
/** A token with less left than this is replaced: iOS may hold a job for days,
 * and the token travels in it. */
export const HOST_TOKEN_RENEW_MS = 7 * DAY_MS;

const KEY = "dosya.backup.hostUpload";
// Readable by a wake on a locked phone, and never carried to another phone:
// the token is this one's.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

type PhotoAccess = "none" | "limited" | "full";
async function photoAccess(): Promise<PhotoAccess> {
  if (!(await hasPhotoAccess())) return "none";
  return (await isPhotoAccessLimited()) ? "limited" : "full";
}

interface SavedToken { value: string; expiresAt: number }
interface Saved {
  status: { workspaceId: string; enabled: boolean; maxBytes: number; at: number } | null;
  token: (SavedToken & { workspaceId: string }) | null;
  /** Replaced, but jobs iOS holds may still carry them. Revoked when the
   * extension goes off, or left to run out. */
  replaced: SavedToken[];
  /** To be revoked, and the server has not confirmed it yet. */
  owed: string[];
  /** The extension or its credentials may be in place. */
  on: boolean;
  syncedAt: number;
  /** How much of the library the app could see at the last sync. */
  access: PhotoAccess | null;
  reportedAt: number;
}
const nothingSaved = (): Saved => ({ status: null, token: null, replaced: [], owed: [], on: false, syncedAt: 0, access: null, reportedAt: 0 });

/** Rejects when the keychain cannot be read. */
async function load(): Promise<Saved> {
  const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
  if (!raw) return nothingSaved();
  try {
    return { ...nothingSaved(), ...(JSON.parse(raw) as Partial<Saved>) };
  } catch {
    return nothingSaved();
  }
}

async function save(s: Saved): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(s), OPTIONS);
}

/**
 * `unknown`: something could not be asked just now (no network, a locked
 * phone), so what was there stays. `unavailable`: this phone or this build
 * cannot do it.
 */
export type HostUploadOutcome = "enabled" | "disabled" | "unknown" | "unavailable";

/** Raised by a sign-out, which does not wait for a sync that is out on the
 * network: that one must put nothing back when it returns. */
let generation = 0;
let tail: Promise<unknown> = Promise.resolve();

/**
 * Brings the extension in line with the settings, the library access and the
 * server's answer. One at a time, in the order asked. Never rejects.
 */
export function syncHostUpload(): Promise<HostUploadOutcome> {
  const mine = generation;
  const next = tail.then(() => syncOnce(mine)).catch((): HostUploadOutcome => "unknown");
  tail = next;
  return next;
}

/** `syncHostUpload`, unless one has got through in the last day and the access
 * to the library is what it was then. */
export async function syncHostUploadDaily(): Promise<void> {
  try {
    if (!photosUploadExtensionAvailableSafe()) return;
    const last = await load();
    if (Date.now() - last.syncedAt < DAY_MS && (await photoAccess()) === last.access) return;
    await syncHostUpload();
  } catch {
    // Asked again by the next trigger.
  }
}

async function syncOnce(mine: number): Promise<HostUploadOutcome> {
  const signedOut = (): boolean => mine !== generation;
  if (signedOut() || !photosUploadExtensionAvailableSafe()) return "unavailable";
  const saved = await load();
  // Settings and a workspace that could not be read say nothing about the choice.
  if ((await useBackupSettings.getState().hydrate()) === "locked") return "unknown";
  const workspaces = useWorkspaceStore.getState();
  if (!workspaces.hydrated && !workspaces.activeId) await workspaces.hydrate();
  const settings = useBackupSettings.getState().settings;
  // One credentials file means one workspace; further destinations stay with the app.
  const workspaceId = resolveBackupDestinations(useWorkspaceStore.getState().activeId, settings)[0];
  if (signedOut()) return "unknown";

  if (saved.owed.length > 0) await revokeOwed(saved);
  const off = async (): Promise<HostUploadOutcome> => {
    if (signedOut()) return "unknown";
    await turnOff(saved);
    saved.syncedAt = Date.now();
    if (!signedOut()) await save(saved);
    return "disabled";
  };

  // iOS decides when to upload and knows no "only while charging".
  if (!settings.autoBackup || settings.chargingOnly || !workspaceId) return await off();
  const access = await photoAccess();
  saved.access = access;
  if (access === "none") return await off();
  if (!(await isLedgerShared())) return await off();
  // Before asking about the new one: the photos must stop going to the old.
  if (saved.token && saved.token.workspaceId !== workspaceId) await turnOff(saved);

  const stopped = (await getExtensionProgress().catch(() => null))?.stoppedReason ?? null;
  const known = saved.status?.workspaceId === workspaceId ? saved.status : null;
  let status = known;
  if (!known || Date.now() - known.at >= HOST_STATUS_TTL_MS || stopped === "host_disabled") {
    try {
      const { enabled, maxBytes } = await getHostStatus(workspaceId);
      status = { workspaceId, enabled, maxBytes, at: Date.now() };
    } catch {
      // Not an answer. An older one still stands.
    }
    if (signedOut()) return "unknown";
  }
  if (status) saved.status = status;
  await mirror(status?.enabled ?? false, status?.at ?? null);
  // Asked about all the same: only where the server offers these uploads is
  // the user told that they need access to the whole library, or that they
  // are off with Wi-Fi only. Before iOS 27 nothing keeps a file that iOS
  // already has on Wi-Fi once the phone leaves it.
  if (access === "limited" || (settings.wifiOnly && !photosUploadExtensionStaysOnWifiSafe())) {
    if (status) return await off();
    await turnOff(saved);
    return "unknown";
  }
  if (!status) return "unknown";
  if (!status.enabled) return await off();

  if (!saved.token || saved.token.expiresAt - Date.now() < HOST_TOKEN_RENEW_MS || stopped === "host_token") {
    try {
      const minted = await createHostToken(workspaceId);
      if (signedOut()) {
        await revokeHostToken({ token: minted.token }).catch(() => {});
        return "unknown";
      }
      if (saved.token) saved.replaced.push({ value: saved.token.value, expiresAt: saved.token.expiresAt });
      saved.replaced = saved.replaced.filter((r) => r.expiresAt > Date.now());
      saved.token = { value: minted.token, expiresAt: minted.expiresAt, workspaceId };
    } catch (e) {
      if (e instanceof HostUploadDisabledError) {
        saved.status = { ...status, enabled: false, at: Date.now() };
        await mirror(false, saved.status.at);
        return await off();
      }
      // The one in hand serves until it runs out or is refused.
      if (!saved.token || saved.token.expiresAt <= Date.now() || stopped === "host_token") return "unknown";
    }
  }
  const token = saved.token;
  // Written down first: whatever happens next, a sign-out knows what to undo.
  saved.on = true;
  await save(saved);

  const written = await writeHostCredentialsSafe({
    token: token.value,
    tokenExpiresAt: token.expiresAt,
    workspaceId,
    baseUrl: HOST_UPLOAD_BASE_URL,
    maxBytes: withinUserLimit(status.maxBytes, settings),
    wifiOnly: settings.wifiOnly,
    // The extension adds the year and the month, as resolveBackupFolder does.
    folderPath: ["Mobile Backup", await deviceFolderName(), "Camera Roll"].join("/"),
  });
  const enabled = await setPhotosUploadExtensionEnabledSafe(written, { preventsExpensiveNetworkAccess: settings.wifiOnly });
  if (signedOut()) {
    await undoLocally();
    return "unknown";
  }
  if (!written || enabled !== true) return "unknown";
  // It stopped over the token or the answer that has just been renewed.
  if (stopped) await setExtState(EXT_STATE_KEYS.stoppedReason, null).catch(() => {});
  saved.syncedAt = Date.now();
  await reportOncePerDay(saved);
  if (!signedOut()) await save(saved);
  return "enabled";
}

/** A file over the user's own size limit goes back to the app the way one over
 * the server's does, and the app then leaves it out. */
function withinUserLimit(serverMax: number, settings: BackupSettings): number {
  const { maxBytes } = settings.filters;
  return maxBytes == null ? serverMax : Math.min(serverMax, maxBytes);
}

/** The largest file the extension takes for this workspace, by the server's
 * last answer. Rejects when the keychain cannot be read. */
export async function hostSizeLimit(workspaceId: string): Promise<number> {
  const { status } = await load();
  return withinUserLimit(status?.workspaceId === workspaceId ? status.maxBytes : DEFAULT_HOST_MAX_BYTES, useBackupSettings.getState().settings);
}

/** What the settings screen shows of the server's answer. */
async function mirror(enabled: boolean, checkedAt: number | null): Promise<void> {
  const now = useBackupSettings.getState().settings.hostUpload;
  if (now.enabled === enabled && now.checkedAt === checkedAt) return;
  await useBackupSettings.getState().update({ hostUpload: { enabled, checkedAt } }).catch(() => {});
}

/** Switch off and credentials away. False when either may still be there. */
async function undoLocally(): Promise<boolean> {
  const enabled = await setPhotosUploadExtensionEnabledSafe(false);
  const cleared = await clearHostCredentialsSafe();
  return enabled === false && cleared;
}

/** Everything `saved` says is in place, undone; `saved` is written back. */
async function turnOff(saved: Saved): Promise<void> {
  if (!saved.on && !saved.token) return;
  saved.owed.push(...(saved.token ? [saved.token.value] : []), ...saved.replaced.filter((r) => r.expiresAt > Date.now()).map((r) => r.value));
  saved.token = null;
  saved.replaced = [];
  saved.on = !(await undoLocally());
  // It will not come back to renew them.
  await releaseLeases("ext").catch(() => {});
  await save(saved);
  await revokeOwed(saved);
}

async function revokeOwed(saved: Saved): Promise<void> {
  if (saved.owed.length === 0) return;
  const owed = saved.owed;
  const done = await Promise.all(owed.map((token) => revokeHostToken({ token }).then(() => true, () => false)));
  saved.owed = owed.filter((_t, i) => !done[i]);
  if (saved.owed.length < owed.length) await save(saved);
}

/**
 * The first step of a sign-out, while the session that may revoke the token is
 * still there. Does not wait for a sync in progress. Never rejects.
 */
export async function signOutHostUpload(): Promise<void> {
  generation += 1;
  try {
    await turnOff(await load());
  } catch {
    // The purge that follows takes away what is on this phone.
  }
}

/** Account purge: nothing of the extension's stays on this phone. The session
 * is gone by now, so nothing is asked of the server. */
export async function forgetHostUpload(): Promise<void> {
  generation += 1;
  // Unreadable counts as on: better one call too many.
  const saved = await load().catch(() => null);
  if (!saved || saved.on || saved.token) await undoLocally();
  await SecureStore.deleteItemAsync(KEY, OPTIONS);
}

/** What the extension's work depends on, in one comparable value. */
function inputsOf(s: BackupSettings, activeId: string | null): string {
  return JSON.stringify([s.autoBackup, s.wifiOnly, s.chargingOnly, s.filters.maxBytes, resolveBackupDestinations(activeId, s)[0] ?? null]);
}

/** Syncs when a setting it depends on, or the workspace, changes. For the
 * signed-in session; returns the stop. */
export function watchHostUpload(): () => void {
  const current = (): string => inputsOf(useBackupSettings.getState().settings, useWorkspaceStore.getState().activeId);
  let last = current();
  const check = (): void => {
    if (!useBackupSettings.getState().hydrated) return;
    const now = current();
    if (now === last) return;
    last = now;
    void syncHostUpload();
  };
  const offSettings = useBackupSettings.subscribe(check);
  const offWorkspace = useWorkspaceStore.subscribe(check);
  return () => { offSettings(); offWorkspace(); };
}

/** The photo library's switch and the extension's own figures together, for
 * the dashboard. Null where the phone or the build cannot do it. */
export async function readHostUploadState(): Promise<(ExtensionProgress & { enabled: boolean }) | null> {
  if (!photosUploadExtensionAvailableSafe()) return null;
  const [state, progress] = await Promise.all([photosUploadExtensionStateSafe(), getExtensionProgress().catch(() => null)]);
  if (!state || !progress) return null;
  return { ...progress, enabled: state.enabled };
}

/** One summary a day of what the extension did, as counts. */
async function reportOncePerDay(saved: Saved): Promise<void> {
  const now = Date.now();
  if (now - saved.reportedAt < DAY_MS) return;
  // The day it is switched on has nothing to tell yet.
  const first = saved.reportedAt === 0;
  saved.reportedAt = now;
  if (first) return;
  const state = await readHostUploadState();
  if (!state) return;
  const ran = state.lastRunAt !== null && now - state.lastRunAt < DAY_MS;
  await reportWake({
    windowKind: "extension",
    settled: state.completed24h,
    queued: state.queued ?? 0,
    outcome: state.stoppedReason ?? (ran ? "ran" : "idle"),
    ...(ran ? { at: Math.floor((state.lastRunAt as number) / 1000) } : { history: false }),
  });
}

/** Test hook: a fresh process. */
export function __resetHostUpload(): void {
  generation = 0;
  tail = Promise.resolve();
}
