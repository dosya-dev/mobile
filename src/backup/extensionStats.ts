import { Platform } from "react-native";
import { photosUploadExtensionAvailableSafe, photosUploadExtensionStateSafe } from "../../modules/dosya-background-upload";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { chainRetirementSwitch, type ChainRetirementInput } from "./chainRetirement";
import { hostSizeLimit } from "./hostUpload";
import { getExtensionProgress, openBackupDatabase, openLedger } from "./ledger";
import { resolveBackupDestinations, useBackupSettings } from "./settings";

/** A week of the photo library's upload extension beside the app's own work. */

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** An extension iOS has not run for this long is not carrying anything,
 * whatever the week's figures still say. */
export const EXTENSION_STALE_MS = 2 * 24 * 60 * 60 * 1000;
/** Same as the orchestrator's; an imported value would create a cycle. */
const MAX_BACKUP_ATTEMPTS = 5;

/** The one workspace the extension uploads to: the first destination. */
function extensionWorkspace(): string | null {
  return resolveBackupDestinations(useWorkspaceStore.getState().activeId, useBackupSettings.getState().settings)[0] ?? null;
}

/**
 * Files finished in the last week. Read from the ledger: the run history keeps
 * only the newest windows and misses what is settled with the app open. The
 * app's figure is everything that is not the extension's, its in-process
 * uploads and the files the server already had included, so it errs towards
 * keeping the chain.
 */
export async function completedLast7d(workspaceId: string, now = Date.now()): Promise<{ extension: number; chain: number }> {
  await openLedger();
  const d = await openBackupDatabase();
  const rows = await d.getAllAsync<{ extension: number | null; chain: number | null }>(
    `SELECT SUM(ext_job_id IS NOT NULL) AS extension, SUM(ext_job_id IS NULL) AS chain FROM backup_assets
      WHERE workspace_id = ? AND status = 'uploaded' AND uploaded_at > ?`,
    workspaceId, now - WEEK_MS,
  );
  return { extension: rows[0]?.extension ?? 0, chain: rows[0]?.chain ?? 0 };
}

/**
 * The pending rows by who can send them. The extension leaves alone what it
 * has handed back, what is over its limit, and what the app has already
 * exported (`staged_path`). A size of 0 is one nobody has read yet: it tries.
 */
export async function pendingByHostLimit(workspaceId: string, maxBytes: number): Promise<{ under: number; over: number }> {
  await openLedger();
  const d = await openBackupDatabase();
  const rows = await d.getAllAsync<{ total: number; over: number | null }>(
    `SELECT COUNT(*) AS total, SUM(COALESCE(host_excluded, 0) <> 0 OR size > ? OR staged_path IS NOT NULL) AS over FROM backup_assets
      WHERE workspace_id = ? AND status = 'pending' AND attempts < ?`,
    maxBytes, workspaceId, MAX_BACKUP_ATTEMPTS,
  );
  const over = rows[0]?.over ?? 0;
  return { under: (rows[0]?.total ?? 0) - over, over };
}

/**
 * What the retirement of the relaunch chain is decided on, for a workspace or
 * for the extension's own. Null where the phone has no such extension. Rejects
 * when the ledger or the keychain cannot be read.
 */
export async function readChainRetirementInput(workspaceId?: string, now = Date.now()): Promise<ChainRetirementInput | null> {
  if (Platform.OS !== "ios" || !photosUploadExtensionAvailableSafe()) return null;
  const served = extensionWorkspace();
  const asked = workspaceId ?? served;
  if (!asked) return null;
  const limit = await hostSizeLimit(asked);
  const [state, progress, week, pending] = await Promise.all([
    photosUploadExtensionStateSafe(), getExtensionProgress(now), completedLast7d(asked, now), pendingByHostLimit(asked, limit),
  ]);
  const working = progress.stoppedReason === null && progress.lastRunAt !== null && now - progress.lastRunAt < EXTENSION_STALE_MS;
  return {
    retireOnExtension: chainRetirementSwitch(),
    extensionEnabled: asked === served && state?.enabled === true && working,
    extensionCompletedLast7d: week.extension,
    chainCompletedLast7d: week.chain,
    pendingUnderHostLimit: pending.under,
    pendingOverHostLimit: pending.over,
    iosMajorMinor: String(Platform.Version),
  };
}
