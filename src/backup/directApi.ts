import { apiRequest, ApiError } from "@/api";

/** Cap shared with the API: `POST /api/upload/init-batch` and
 * `POST /api/upload/complete-direct` both refuse more than this many entries
 * in one call. `initBatch` slices to it; `completeDirect` chunks by it. */
export const BATCH_MAX = 200;

export interface InitBatchEntry {
  client_ref: string;
  file_name: string;
  file_size: number;
  mime_type: string;
  folder_id: string | null;
}

export interface InitBatchUpload {
  client_ref: string;
  session_id: string;
  url: string;
  headers: Record<string, string>;
  expires_at: number;
}

export interface InitBatchRefusal {
  client_ref: string;
  error: string;
  code?: string;
  /** Seconds to wait before asking again, sent with `busy`. Absent on servers
   * older than the field. */
  retry_after_s?: number;
}

export interface CompleteEntry {
  session_id: string;
  fingerprint?: string | null;
  source_created_at?: number;
  source_modified_at?: number;
}

export interface CompleteResult {
  session_id: string;
  file_id: string;
  version: number;
  size_bytes: number;
  /** True when the server had already finished this session on its own, having
   * seen the object arrive, and this call only confirms it. The entry is a
   * success like any other: `file_id` is the file. Absent otherwise, and on
   * servers older than the field. */
  already_completed?: boolean;
}

/** The code resign-direct refuses a session with once the server has finished
 * it: there is nothing left to send. `completeDirect` for the same session
 * answers with its `file_id`. */
export const SESSION_COMPLETED_CODE = "completed";

export interface CompleteRefusal {
  session_id: string;
  code: string;
  error: string;
  /** As on `InitBatchRefusal`. */
  retry_after_s?: number;
}

/** Thrown when the API refuses a batch with `code: "direct_unavailable"` -
 * an EU-bucket workspace, where direct-to-storage upload cannot work. The
 * transport catches this specifically and falls back to the in-process
 * runner rather than treating it as a generic failure. */
export class DirectUnavailableError extends Error {
  constructor() {
    super("Direct upload is not available for this workspace");
    this.name = "DirectUnavailableError";
  }
}

/**
 * A 404 counts as direct-unavailable too: the route simply is not there. That
 * is what an app whose API has not caught up with it sees (a TestFlight build
 * against an older deployment, a rollback), and without this the transport
 * treated it as a per-asset failure and burned an attempt on every photo in
 * the library against an endpoint that could never answer.
 */
function isDirectUnavailable(e: unknown): boolean {
  return e instanceof ApiError && (e.code === "direct_unavailable" || e.status === 404);
}

/** The marker the server puts in every refusal while writes to the main
 * database are paused (`apps/api/src/lib/writes-paused.ts`). Older
 * deployments answer with a generic body and only the Retry-After header. */
export const WRITES_PAUSED_MARKER = "dosya_writes_paused";
export const WRITES_PAUSED_CODE = "writes_paused";
/** What the server asks for when it sends no Retry-After of its own. */
export const WRITES_PAUSED_DEFAULT_RETRY_S = 60;

/**
 * The server is not down, it is holding writes for a while and said for how
 * long. Not an outage: the transport sets a timed hold on the workspace for
 * `retryAfterS` seconds, with no strike and no attempt charged to any row.
 */
export class WritesPausedError extends Error {
  readonly retryAfterS: number;
  constructor(retryAfterS: number) {
    super("Writes are paused for a moment");
    this.name = "WritesPausedError";
    this.retryAfterS = retryAfterS;
  }
}

/**
 * A 503 that stands for "writes paused, come back in N seconds": the paused
 * code or marker when the server sends them, or - on a deployment that sends
 * neither - a Retry-After header, which no other 503 of ours carries.
 */
export function isWritesPaused(e: unknown): boolean {
  if (e instanceof WritesPausedError) return true;
  if (!(e instanceof ApiError) || e.status !== 503) return false;
  if (e.code === WRITES_PAUSED_CODE) return true;
  if (typeof e.message === "string" && e.message.includes(WRITES_PAUSED_MARKER)) return true;
  return typeof e.retryAfterS === "number" && e.retryAfterS > 0;
}

/** The hold a paused answer asks for, in seconds. */
export function writesPausedRetryAfterS(e: unknown): number {
  if (e instanceof WritesPausedError) return e.retryAfterS;
  const s = e instanceof ApiError ? e.retryAfterS : undefined;
  return typeof s === "number" && s > 0 ? s : WRITES_PAUSED_DEFAULT_RETRY_S;
}

/**
 * The API could not answer at all, as opposed to answering "no": a 5xx, or no
 * response (the client raises `ApiError(..., 0)` for a network failure).
 *
 * Told apart from a refusal because the transport counts these: a handful in a
 * row means the direct path is not working right now, whatever the reason, and
 * the in-process uploader is a better answer than staging a batch per run that
 * can never be handed over.
 *
 * A paused-writes 503 is neither: the server answered, with a time. It is
 * `isWritesPaused` and never an outage, or a planned pause of a minute parked
 * every workspace on the in-process path for the life of the process.
 */
export function isInitBatchOutage(e: unknown): boolean {
  if (e instanceof DirectUnavailableError) return false;
  if (isWritesPaused(e)) return false;
  if (e instanceof ApiError) return e.status >= 500 || e.status === 0;
  // Anything that is not an ApiError never reached the request layer.
  return true;
}

export async function initBatch(
  workspaceId: string,
  files: InitBatchEntry[],
  opts: { signal?: AbortSignal } = {},
): Promise<{ uploads: InitBatchUpload[]; refused: InitBatchRefusal[] }> {
  try {
    const res = await apiRequest<{ ok: true; uploads: InitBatchUpload[]; refused: InitBatchRefusal[] }>(
      "/api/upload/init-batch",
      { method: "POST", body: { workspace_id: workspaceId, files: files.slice(0, BATCH_MAX) }, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
    return { uploads: res.uploads ?? [], refused: res.refused ?? [] };
  } catch (e) {
    if (isDirectUnavailable(e)) throw new DirectUnavailableError();
    if (isWritesPaused(e)) throw new WritesPausedError(writesPausedRetryAfterS(e));
    throw e;
  }
}

export async function completeDirect(
  entries: CompleteEntry[],
): Promise<{ completed: CompleteResult[]; refused: CompleteRefusal[] }> {
  const completed: CompleteResult[] = [];
  const refused: CompleteRefusal[] = [];
  for (let i = 0; i < entries.length; i += BATCH_MAX) {
    const res = await apiRequest<{ ok: true; completed: CompleteResult[]; refused: CompleteRefusal[] }>(
      "/api/upload/complete-direct",
      { method: "POST", body: { sessions: entries.slice(i, i + BATCH_MAX) } },
    );
    completed.push(...(res.completed ?? []));
    refused.push(...(res.refused ?? []));
  }
  return { completed, refused };
}
