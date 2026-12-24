import * as Network from "expo-network";
import { API_BASE_URL, ApiError, apiRequest, contextHeaders, noteBookmark, readAnswer } from "@/api";
import { t } from "@/lib/i18n";
import { answerJson } from "./putFile";
import type { UploadResult, UploadSource } from "./runner";
import type { UploadItem } from "./types";
import { NoAnswerError, UploadHttpError } from "./uploadError";
import { keyFor, newUploadKey, type UploadKey } from "./uploadKey";

/**
 * Files up to this size go up in one request (PUT /api/upload/file) instead of
 * init and a PUT, which saves them a round trip.
 *
 * The server takes up to 50 MB there, and larger files still keep the old way.
 * The reason was measured: a refusal (no space, no permission, not signed in)
 * reaches the phone only after the whole body was sent. For a small file that
 * costs nothing. For 40 MB on a phone line it costs a minute, and init would
 * have said no at once.
 */
export const ONE_REQUEST_MAX_BYTES = 8 * 1024 * 1024;

// While the first try is still running, the same key is sent again this often.
const MAX_REPEATS_WHILE_RUNNING = 2;

/** The address of a one-request upload, or null when the name has no place in a URL. */
function addressOf(item: UploadItem, workspaceId: string): string | null {
  const query = {
    workspace_id: workspaceId,
    file_name: item.name,
    folder_id: item.folderId,
    file_id: item.versionOfFileId,
    expected_version: item.expectedVersion === undefined ? null : String(item.expectedVersion),
  };
  try {
    const parts = Object.entries(query).flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : []));
    return `${API_BASE_URL}/api/upload/file?${parts.join("&")}`;
  } catch {
    // Half of a surrogate pair, as in a name that was cut in the middle of an
    // emoji. init takes the name in JSON, which can carry it.
    return null;
  }
}

/** The network layer hands header names over as they arrived, so the case is not to be relied on. */
function headerOf(headers: Record<string, string> | undefined, name: string): string | null {
  const hit = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase());
  return hit ? String(hit[1]) : null;
}

/** Wait, but not longer than the upload is wanted. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal?.addEventListener("abort", end);
  });
}

/**
 * Upload a file in one request.
 *
 * Resolves with the stored file, or with `{ bytes }` when the server does not
 * take this file this way: `uploadOne` then goes on with init and a PUT, once.
 * `bytes` is the length of the file as the system measured it, when it was sent.
 *
 * Every other answer is final, and a refusal is the error init would have given.
 * When nobody knows whether the file arrived (no answer, a 5xx), the error is one
 * the queue retries, and the item keeps its key: the server then answers the
 * repeat with the file it has instead of storing it again.
 */
export async function sendInOneRequest(
  item: UploadItem,
  workspaceId: string,
  source: UploadSource,
  onKey?: (key: UploadKey) => void,
  signal?: AbortSignal,
): Promise<UploadResult | { bytes: number | null }> {
  const url = addressOf(item, workspaceId);
  if (!url) return { bytes: null };

  // Without a connection the upload task of iOS does not fail. It waits for one,
  // for days if need be, and nobody would hear why nothing happens. So a phone
  // that reports none asks for something small first, which fails at once, as
  // init does. If the phone was wrong, the upload simply goes on.
  const network = await Network.getNetworkStateAsync().catch(() => null);
  if (network?.isConnected === false) await apiRequest("/api/me");

  // A key belongs to one upload: these bytes, under this name, to this place.
  const what = JSON.stringify([workspaceId, item.folderId, item.name, item.versionOfFileId ?? null, source.size, source.modified, ...(item.expectedVersion === undefined ? [] : [item.expectedVersion])]);
  let key = keyFor(item.uploadKey, what);
  if (key !== item.uploadKey) onKey?.(key);
  let repeats = 0;
  let replaced = false;

  for (;;) {
    const { res, bytes } = await source.send(url, { ...contextHeaders(), "X-Dosya-Idempotency-Key": key.key }).catch((e: unknown) => {
      // Said the way apiRequest says it. The system's own words are kept only
      // for a file it could not read.
      if (e instanceof NoAnswerError && !e.local) throw new NoAnswerError(t("common.error.networkRequestFailed"), false);
      throw e;
    });
    const headers = { get: (name: string) => headerOf(res.headers, name) };
    noteBookmark(headers.get("x-d1-bookmark"));
    const json = answerJson(res);
    // The door marks all its answers, refusals too. Without the mark, somebody
    // else answered: a server that does not know this way, or a gate before it.
    const fromDoor = headers.get("X-Dosya-Upload") === "one-shot";

    if (json?.code === "upload_one_shot_too_large" || (!fromDoor && [404, 405, 413].includes(res.status))) return { bytes };

    if (res.status === 409) {
      // "Still running" has a Retry-After and no code, unlike every other 409.
      const wait = json?.code ? null : headers.get("retry-after");
      if (wait !== null && repeats < MAX_REPEATS_WHILE_RUNNING) {
        repeats += 1;
        await pause((Number(wait) || 5) * 1000, signal);
        continue;
      }
      if (!replaced && (wait !== null || json?.code === "idempotency_key_reused")) {
        replaced = true;
        repeats = 0;
        key = keyFor(undefined, what);
        onKey?.(key);
        continue;
      }
    }

    let answer: unknown;
    try {
      answer = readAnswer({ status: res.status, ok: res.status >= 200 && res.status < 300, headers }, json);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 500 && e.code !== "surface_disabled") throw new UploadHttpError(e.message, e.status);
      // Refused by the door itself: nothing is stored under this key, and the
      // next try is a new upload. An answer from before the door says nothing
      // about an earlier try, so the key stays.
      if (fromDoor && res.status >= 400) onKey?.(newUploadKey());
      throw e;
    }
    const stored = storedFile(answer);
    // A hotel's sign-in page also answers with 200. init used to notice that.
    if (!stored.fileId) throw new ApiError(t("common.error.malformedServerResponse"), res.status);
    return stored;
  }
}

/** The stored file, as every upload door answers it. */
export function storedFile(json: any): UploadResult {
  const file = json?.file ?? {};
  return {
    fileId: file.id ?? "",
    // The server measures what actually landed in storage. Handed back so the
    // backup completion handler can compare it with the local size.
    sizeBytes: typeof file.size_bytes === "number" && Number.isFinite(file.size_bytes) ? file.size_bytes : null,
    ...(typeof file.version === "number" ? { version: file.version } : {}),
  };
}
