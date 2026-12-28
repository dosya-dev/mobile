import * as FileSystem from "expo-file-system/legacy";
import { getItem, setItem } from "@/lib/keychain";
import { apiRequest, API_BASE_URL } from "@/api";
import { ApiError } from "@/api/errors";
import { getAccessToken } from "@/auth/authStore";
import type { UploadItem } from "./types";
import type { UploadKey } from "./uploadKey";
import { UploadCancelledError } from "./cancel";
import { ONE_REQUEST_MAX_BYTES, sendInOneRequest, storedFile } from "./oneRequest";
import { answerJson, inOurStorage, putFile, renewAccess, sourceMissing } from "./putFile";
import { sourceTimeHeaders } from "./sourceTime";
import { uploadResumable, type ResumableSession } from "./resumable";
import { NoAnswerError, UploadHttpError } from "./uploadError";
import { t } from "@/lib/i18n";

interface InitResponse {
  ok: true;
  session_id: string;
  upload_url: string;
  /**
   * Present for any file over the server's multipart threshold (50 MB, see
   * apps/api/src/pages/api/upload/init.ts). The three URLs were always in the
   * response; this client simply used to drop them and give up.
   */
  resumable?: {
    part_size: number;
    total_parts: number;
    part_upload_url?: string;
    complete_url?: string;
    status_url?: string;
    parallel_parts?: boolean;
  } | null;
}

// Whether THIS device's NSURLSession can read Photos-library file:// paths
// directly. "direct" halves per-photo disk I/O (no cache copy); "copy" is the
// safe fallback for devices where direct reads fail (NSURLErrorDomain -1).
// Learned once from a real upload, then persisted.
const DIRECT_CAPABILITY_KEY = "dosya.upload.directCapability";
let directCapability: "unknown" | "direct" | "copy" = "unknown";
let capabilityLoaded = false;

async function loadDirectCapability(): Promise<void> {
  if (capabilityLoaded) return;
  capabilityLoaded = true;
  try {
    const v = await getItem(DIRECT_CAPABILITY_KEY);
    if (v === "direct" || v === "copy") directCapability = v;
  } catch {
    /* stays unknown - decided by the next upload */
  }
}

function persistDirectCapability(v: "direct" | "copy"): void {
  directCapability = v;
  try {
    void setItem(DIRECT_CAPABILITY_KEY, v).catch(() => {});
  } catch {
    /* best-effort */
  }
}

// The signature of "the file could not be READ from its source" - distinct
// from network failures, which must NOT flip the device to copy mode.
const READ_FAILURE = /NSURLErrorDomain.{0,24}-1(\D|$)|couldn.?t be (read|opened)|no permission|does not exist/i;

// Test hook.
export function __resetDirectCapability(): void {
  directCapability = "unknown";
  capabilityLoaded = false;
}

export interface UploadResult {
  fileId: string;
  /** Bytes the server reports having stored, or null when the response had no count. */
  sizeBytes: number | null;
  /** The version the bytes were stored as, when the response names it. */
  version?: number;
}

/** The file of one upload, for as many tries as that upload takes. */
export interface UploadSource {
  /** The best size known before anything is sent, or null when nobody can tell. */
  size: number | null;
  /** When the file was last changed, where that can be told. */
  modified: number | null;
  /**
   * PUT the file to `url`, with `headers` on top of those every upload carries.
   * `bytes` is its length as the system measured it on the way.
   */
  send(url: string, headers?: Record<string, string>): Promise<{ res: FileSystem.FileSystemUploadResult; bytes: number | null }>;
  /** Drop the copy, if one had to be made. */
  release(): void;
}

async function openSource(item: UploadItem, onProgress: (p: number) => void, signal?: AbortSignal, sessionType?: FileSystem.FileSystemSessionType): Promise<UploadSource> {
  // The native upload task (NSURLSession) can't reliably read a source outside
  // our sandbox - e.g. an iOS Photos-library file:// path from a backup - which
  // surfaces as `NSURLErrorDomain -1`. Copy it into our own cache first (the
  // same thing the image picker does), upload that, then clean up. Best-effort:
  // fall back to the original uri if the copy fails.
  const cachePath = `${FileSystem.cacheDirectory}upload-${item.id.replace(/[^a-zA-Z0-9]/g, "_")}`;
  let src = item.uri;
  let copied = false;
  // Only sources OUTSIDE our sandbox (e.g. an iOS Photos-library path) may need
  // the cache-copy treatment. Picker / backup-cache uris are already readable.
  const inSandbox = inOurStorage(item.uri);

  // A picker can hand over a wrong size, or none. A file of our own is measured.
  // For one outside, a look is only good enough to fill in a missing size: that
  // it "does not exist" there is for the read below to find out.
  let size = item.size > 0 ? item.size : null;
  let modified: number | null = null;
  if (inSandbox || size === null) {
    const info = await FileSystem.getInfoAsync(item.uri).catch(() => null);
    if (inSandbox && info && !info.exists) throw sourceMissing(item.uri);
    if (info?.exists && (inSandbox || info.size > 0)) {
      size = info.size ?? size;
      modified = info.modificationTime ?? null;
    }
  }

  const copyToCache = async () => {
    await FileSystem.copyAsync({ from: item.uri, to: cachePath });
    src = cachePath;
    copied = true;
  };

  const send = async (url: string, headers?: Record<string, string>) => {
    if (!inSandbox && !copied) {
      await loadDirectCapability();
      if (directCapability === "copy") {
        try {
          await copyToCache();
        } catch {
          /* keep the original uri - the upload attempt decides */
        }
      }
    }

    // Read the token PER ATTEMPT, never once up front. The access token lives 1
    // hour; a backup routinely runs longer, so a value captured before the first
    // file is already dead by the time the queue reaches the last one - and the
    // native upload task can't use apiRequest's transparent 401 retry.
    let token: string | null = null;
    let bytes: number | null = null;
    const attempt = () => {
      token = getAccessToken();
      return putFile(url, src, {
        headers: {
          "Content-Type": item.mime,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...sourceTimeHeaders(item),
          ...headers,
        },
        onSent: (sent, total) => {
          if (total <= 0) return;
          bytes = total;
          onProgress(sent / total);
        },
        signal,
        ...(sessionType !== undefined ? { sessionType } : {}),
      });
    };
    // Keep the native message (e.g. NSURLErrorDomain codes) + resolved source.
    const target = url.split("?")[0];
    const slice = () => src.slice(0, 16);
    const failed = (e: unknown, words: (detail: string) => string) => {
      if (e instanceof UploadCancelledError) return e;
      return new NoAnswerError(words(e instanceof Error ? e.message : String(e)), !(e instanceof NoAnswerError) || e.local);
    };

    let res: FileSystem.FileSystemUploadResult;
    try {
      res = await attempt();
      // A successful DIRECT read from outside the sandbox proves the fast path.
      if (!inSandbox && !copied && directCapability === "unknown") persistDirectCapability("direct");
    } catch (e) {
      // Direct read failed on a Photos-library path: remember that this device
      // needs copies, make the copy, and retry ONCE. Network errors rethrow -
      // they must not flip the device into permanent copy mode.
      if (inSandbox || copied || !(e instanceof NoAnswerError) || !READ_FAILURE.test(e.message)) {
        throw failed(e, (detail) => t("common.label.detailTargetUrlSrcSlice", { detail, url: target, slice: slice() }));
      }
      persistDirectCapability("copy");
      try {
        await copyToCache();
        res = await attempt();
      } catch (e2) {
        throw failed(e2, (d2) => t("common.label.d2TargetUrlSrcSliceAfterCopyFallback", { d2, url: target, slice: slice() }));
      }
    }
    // Retry ONCE, and only when there is a new token to retry with.
    if (res.status === 401 && (await renewAccess(token))) {
      try {
        res = await attempt();
      } catch (e) {
        throw failed(e, (d) => t("common.label.dTargetUrlAfterTokenRefresh", { d, url: target }));
      }
    }
    return { res, bytes };
  };

  return {
    size,
    modified,
    send,
    release: () => {
      if (copied) void FileSystem.deleteAsync(cachePath, { idempotent: true }).catch(() => {});
    },
  };
}

/** Answers that are about the session or its file, and will be the same on the next try. */
const SESSION_OVER = [400, 404, 409, 410, 413];

/**
 * Whether a failed resume means that the stored session is of no use any more.
 * No connection, a server that is down or busy, a sign-in that has run out and
 * Stop say nothing about it, and giving it up for one of them would send every
 * part of a long video again.
 */
function endsSession(e: unknown): boolean {
  const status = answeredStatus(e);
  return status !== null && SESSION_OVER.includes(status);
}

const answeredStatus = (e: unknown): number | null =>
  e instanceof UploadHttpError || e instanceof ApiError ? e.status : null;

export async function uploadOne(
  item: UploadItem,
  workspaceId: string,
  onProgress: (p: number) => void,
  opts?: {
    /**
     * Called with a multipart session to store on the item, or null to drop
     * one that turned out to be dead. The caller owns the queue, so it is the
     * only thing that can make a session outlive this call.
     */
    onSession?: (s: ResumableSession | null) => void;
    /** The same for the key a one-request upload goes out under (see uploadKey.ts). */
    onKey?: (key: UploadKey) => void;
    /**
     * Ask init before a byte goes up, also for a small file. For an item that
     * waits for a free upload slot: it asks again and again, and the
     * one-request way says no only after the whole file was sent. And for an
     * upload that somebody waits for: on a network that leads nowhere init
     * fails after a minute, but iOS keeps a file it was handed until there is a
     * better one, for days if need be.
     */
    askFirst?: boolean;
    /** Ends the upload when it fires (see cancel.ts). */
    signal?: AbortSignal;
    /** The URLSession the whole file goes out on (see putFile.ts). The parts of a large file never use it. */
    sessionType?: FileSystem.FileSystemSessionType;
  },
): Promise<UploadResult> {
  // A stored session means this is a retry of a large file. Resume it and skip
  // init entirely - a second init would orphan the session this one belongs to.
  const stored = item.resumableSession;
  if (stored) {
    try {
      const fileId = await uploadResumable(item, workspaceId, onProgress, { savedSession: stored, signal: opts?.signal });
      return { fileId, sizeBytes: null };
    } catch (e) {
      // The server sweeps abandoned sessions, so a stored one can be dead by
      // the time a retry reaches it - and retrying it forever would never
      // recover. Drop it then; the next attempt starts a fresh upload. Without
      // such an answer the parts that are up are still good.
      if (endsSession(e)) opts?.onSession?.(null);
      // A session that is gone, or whose parts are (there was no room for the
      // file at the end), says nothing against the file: the fresh upload
      // starts right here, once. The other answers can be about the file, so
      // the person sees them first.
      if (answeredStatus(e) !== 404) throw e;
      if (opts?.signal?.aborted) throw new UploadCancelledError();
    }
  }

  const source = await openSource(item, onProgress, opts?.signal, opts?.sessionType);
  try {
    let size = source.size;
    if (!opts?.askFirst && (size === null || size <= ONE_REQUEST_MAX_BYTES)) {
      const sent = await sendInOneRequest(item, workspaceId, source, opts?.onKey, opts?.signal);
      if ("fileId" in sent) return sent;
      size = sent.bytes ?? size;
    }
    return await uploadInTwoSteps({ ...item, size: size ?? item.size }, workspaceId, source, onProgress, opts);
  } finally {
    source.release();
  }
}

/** init, then one PUT, or parts for a large file. `item.size` is the size of the file as it is now. */
async function uploadInTwoSteps(
  item: UploadItem,
  workspaceId: string,
  source: UploadSource,
  onProgress: (p: number) => void,
  opts?: { onSession?: (s: ResumableSession | null) => void; signal?: AbortSignal },
): Promise<UploadResult> {
  // init runs through the API client (auto-refreshes the access token).
  const init = await apiRequest<InitResponse>("/api/upload/init", {
    method: "POST",
    body: {
      workspace_id: workspaceId,
      file_name: item.name,
      file_size: item.size,
      mime_type: item.mime,
      folder_id: item.folderId,
      ...(item.versionOfFileId ? { file_id: item.versionOfFileId } : {}),
      ...(item.expectedVersion !== undefined ? { expected_version: item.expectedVersion } : {}),
    },
  });

  // Over the server's multipart threshold. This used to throw "Large files
  // (over 50 MB) aren't supported for mobile upload yet." while a complete
  // resumable uploader sat in the same folder, used only by photo backup.
  if (init.resumable) {
    const { part_upload_url, complete_url, status_url, part_size } = init.resumable;
    if (!part_upload_url || !complete_url || !status_url) {
      // Better a clear refusal than parts PUT at "undefined/1".
      throw new Error(t("common.error.theServerOfferedAResumableUploadWithoutPartURLs"));
    }
    // Hand over THIS session rather than letting uploadResumable open its own.
    // A second init orphans the one above, and every session holds a workspace
    // concurrency slot until the server reclaims it - so a few retries of one
    // big video could lock the account out of transfers entirely.
    const session: ResumableSession = {
      sessionId: init.session_id,
      fileSize: item.size,
      partSize: part_size,
      partUploadUrl: part_upload_url,
      completeUrl: complete_url,
      statusUrl: status_url,
      ...(init.resumable.parallel_parts === true ? { parallelParts: true } : {}),
    };
    // Stored BEFORE any part goes up, so a failure half way through resumes
    // rather than opening a second session next time.
    opts?.onSession?.(session);
    const fileId = await uploadResumable(item, workspaceId, onProgress, { savedSession: session, signal: opts?.signal });
    // The multipart completion response carries no measured byte count, so
    // there is nothing to hand the backup truncation check here.
    return { fileId, sizeBytes: null };
  }

  const { res } = await source.send(`${API_BASE_URL}${init.upload_url}`).catch((e: unknown) => {
    // Nobody comes back to a cancelled upload, and its session holds an upload
    // slot for minutes. If the request fails, the server clears it up later.
    if (e instanceof UploadCancelledError) void apiRequest(`/api/upload/${init.session_id}`, { method: "DELETE" }).catch(() => {});
    throw e;
  });
  const json = answerJson(res);
  if (res.status >= 400) {
    const fallback = t("common.error.uploadFailedStatus", { status: String(res.status) });
    const msg = json?.error ?? fallback;
    // The status travels only with our own wording: the server's text is classified by what it says.
    throw new UploadHttpError(msg, msg === fallback ? res.status : null);
  }
  return storedFile(json);
}

// How long a part file of a large upload may lie in the cache before the sweep
// takes it for a leftover. A part is on its way for minutes at most.
const PART_FILE_MAX_AGE_S = 24 * 60 * 60;

/**
 * Delete orphaned `upload-*` temp copies and `bk_part_*` part files left in the
 * cache by an upload that was killed mid-flight (cleanup normally runs on
 * success + failure, but not on a process kill). Call once at app start so the
 * cache can't slowly grow.
 *
 * `keep` names staged copies the persisted upload queue still points at (see
 * upload/persist.ts) - the share sheet stages into this same prefix, and a
 * queued share must survive the relaunch that this sweep runs on. A part file
 * goes only when it is old: a backup may be sending parts already.
 */
export async function sweepUploadCache(keep: ReadonlySet<string> = new Set()): Promise<void> {
  try {
    const dir = FileSystem.cacheDirectory;
    if (!dir) return;
    const names = await FileSystem.readDirectoryAsync(dir);
    const isOrphan = async (n: string): Promise<boolean> => {
      if (n.startsWith("upload-")) return !keep.has(dir + n);
      if (!n.startsWith("bk_part_")) return false;
      const info = await FileSystem.getInfoAsync(dir + n);
      return info.exists && Date.now() / 1000 - info.modificationTime > PART_FILE_MAX_AGE_S;
    };
    await Promise.all(
      names.map(async (n) => {
        try {
          if (await isOrphan(n)) await FileSystem.deleteAsync(dir + n, { idempotent: true });
        } catch {
          /* the next launch tries again */
        }
      }),
    );
  } catch {
    /* best-effort */
  }
}
