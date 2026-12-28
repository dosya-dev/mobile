import { apiRequest } from "@/api";
import { ensureDeviceId } from "@/lib/deviceId";

/**
 * `signal` bounds the call to a background window: the planner passes one
 * that fires just before iOS closes the relaunch, so the request fails fast
 * instead of being killed mid-answer. Left out of the request when absent,
 * exactly as before.
 */
export async function checkFingerprints(workspaceId: string, fingerprints: string[], opts: { signal?: AbortSignal } = {}): Promise<Record<string, string>> {
  if (fingerprints.length === 0) return {};
  const res = await apiRequest<{ ok: true; existing: Record<string, string> }>("/api/backup/check", {
    method: "POST",
    body: { workspace_id: workspaceId, fingerprints },
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return res.existing ?? {};
}

/** A fresh upload link for a direct session whose first one ran out. */
export interface ResignedUpload {
  session_id: string;
  url: string;
  headers: Record<string, string>;
  /** Epoch seconds, as init-batch reports it. */
  expires_at: number;
}

export interface ResignRefusal {
  session_id: string;
  code?: string;
  error?: string;
  /** The stored file, when the code is `completed`. */
  file_id?: string;
}

/**
 * New links for direct sessions whose presigned PUT expired before iOS got to
 * them (a job deferred for days under Low Power Mode). The session and its
 * ledger row stay as they are; only the link changes. Throws like any other
 * request: a 404 means the server does not have the route yet, and the caller
 * stops asking for a day.
 */
export async function resignDirect(sessionIds: string[], opts: { signal?: AbortSignal } = {}): Promise<{ uploads: ResignedUpload[]; refused: ResignRefusal[] }> {
  if (sessionIds.length === 0) return { uploads: [], refused: [] };
  const res = await apiRequest<{ ok: true; uploads?: ResignedUpload[]; refused?: ResignRefusal[] }>("/api/upload/resign-direct", {
    method: "POST",
    body: { session_ids: sessionIds },
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return { uploads: res.uploads ?? [], refused: res.refused ?? [] };
}

export async function recordFingerprint(workspaceId: string, fingerprint: string, fileId: string): Promise<void> {
  await apiRequest<{ ok: true }>("/api/backup/record", {
    method: "POST",
    body: { workspace_id: workspaceId, fingerprint, file_id: fileId },
  });
}

/**
 * Tell the server that backup has paused, so it becomes a real notification
 * (spec §5.9 `backup_failed`) instead of a tray alert nobody else can see.
 *
 * The device id travels on `X-Dosya-Device`, attached by `apiRequest` from the
 * resolved value - so `ensureDeviceId()` is awaited first rather than trusted
 * to have landed. Without a device id the endpoint refuses the report: the
 * notification's dedupe key is `backup_failed:{deviceId}`, and falling back to
 * the account would merge two handsets into one suppression.
 *
 * Only codes and numbers go out. The engine's own reason string is an API
 * error message, and the server renders {reason} into a push payload and an
 * email body - see apps/api/src/lib/notifications/backup.ts.
 */
export async function reportBackupPause(report: {
  reasonCode: string;
  deviceKind: string;
  pendingCount: number;
  pendingBytes: number;
}): Promise<void> {
  await ensureDeviceId();
  await apiRequest<{ ok: true }>("/api/backup/alert", {
    method: "POST",
    body: {
      reason_code: report.reasonCode,
      device_kind: report.deviceKind,
      pending_count: report.pendingCount,
      pending_bytes: report.pendingBytes,
    },
  });
}
