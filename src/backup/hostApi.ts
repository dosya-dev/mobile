import { apiRequest, ApiError } from "@/api";

/**
 * The client for uploads the photo library makes on its own: whether the
 * server takes them for a workspace, and the token they carry. The uploads
 * themselves are sent by iOS from another process, never from here.
 */

/** The only address the extension may upload to. Its Info.plist names the same
 * one (`BackgroundUploadURLBase`), and iOS checks against that. */
export const HOST_UPLOAD_BASE_URL = "https://api.dosya.dev";
/** What the server takes in one request unless it says otherwise: 95 MiB, a
 * margin under the 100 MB its edge refuses. */
export const DEFAULT_HOST_MAX_BYTES = 95 * 1024 * 1024;
export const HOST_DISABLED_CODE = "host_disabled";

export interface HostStatus {
  enabled: boolean;
  maxBytes: number;
  baseUrl: string;
}

export interface HostToken {
  token: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** The server does not take these uploads for this workspace. Not a failure
 * to retry: turn the extension off. */
export class HostUploadDisabledError extends Error {
  constructor() {
    super("Host uploads are not available for this workspace");
    this.name = "HostUploadDisabledError";
  }
}

/** A 404 is a server without the routes, which is the same answer. */
function saysDisabled(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.code === HOST_DISABLED_CODE);
}

/**
 * Whether the workspace may use the extension. Only an answer reads as "no":
 * a network failure or a 5xx throws, so that one bad request does not switch
 * off what was on.
 */
export async function getHostStatus(workspaceId: string, opts: { signal?: AbortSignal } = {}): Promise<HostStatus> {
  const off: HostStatus = { enabled: false, maxBytes: DEFAULT_HOST_MAX_BYTES, baseUrl: HOST_UPLOAD_BASE_URL };
  try {
    const res = await apiRequest<{ enabled?: boolean; max_bytes?: number; base_url?: string }>(
      `/api/backup/host/status?workspace_id=${encodeURIComponent(workspaceId)}`,
      opts.signal ? { signal: opts.signal } : {},
    );
    const maxBytes = typeof res?.max_bytes === "number" && res.max_bytes > 0 ? res.max_bytes : DEFAULT_HOST_MAX_BYTES;
    const baseUrl = (res?.base_url ?? HOST_UPLOAD_BASE_URL).replace(/\/+$/, "");
    // iOS would refuse any other address, and the token must not go to one.
    return { enabled: res?.enabled === true && baseUrl === HOST_UPLOAD_BASE_URL, maxBytes, baseUrl: HOST_UPLOAD_BASE_URL };
  } catch (e) {
    if (saysDisabled(e)) return off;
    throw e;
  }
}

/** Mints a token the upload host accepts and nothing else does. */
export async function createHostToken(workspaceId: string): Promise<HostToken> {
  try {
    const res = await apiRequest<{ token: string; expires_at: number }>(
      "/api/backup/host/token", { method: "POST", body: { workspace_id: workspaceId } },
    );
    if (!res?.token || !Number.isFinite(res.expires_at)) throw new Error("The server sent no host token");
    return { token: res.token, expiresAt: res.expires_at * 1000 };
  } catch (e) {
    if (saysDisabled(e)) throw new HostUploadDisabledError();
    throw e;
  }
}

/**
 * Revokes one token, or with only a workspace every one of the caller's for
 * it. Pass the token where it is known: the same person's other phone has its
 * own. Needs the session, so sign-out calls it before dropping that. A server
 * without the route has nothing to revoke.
 */
export async function revokeHostToken(which: { token: string } | { workspaceId: string }): Promise<void> {
  try {
    await apiRequest("/api/backup/host/token", {
      method: "DELETE",
      body: "token" in which ? { token: which.token } : { workspace_id: which.workspaceId },
    });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return;
    throw e;
  }
}
