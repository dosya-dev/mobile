import * as FileSystem from "expo-file-system/legacy";
import { getAccessToken, refreshSession } from "@/auth/authStore";
import { UploadCancelledError } from "./cancel";
import { NoAnswerError } from "./uploadError";
import { t } from "@/lib/i18n";

// How the two systems say that a file could not be READ, so nothing went out.
// Every other end without an answer is the connection's.
const UNREADABLE = /NSURLErrorDomain.{0,24}-(1|110[0-3])(\D|$)|couldn.?t be (read|opened)|no permission|does(n.?t| not) exist|isn.?t readable|open failed/i;

/** In our own cache or documents folder: the upload task can always read it, and a look at it can be trusted. */
export function inOurStorage(uri: string): boolean {
  return (
    (!!FileSystem.cacheDirectory && uri.startsWith(FileSystem.cacheDirectory)) ||
    (!!FileSystem.documentDirectory && uri.startsWith(FileSystem.documentDirectory))
  );
}

interface PutOptions {
  headers: Record<string, string>;
  /** Bytes on the wire so far, and the length of the file as the system measured it. */
  onSent?: (sent: number, total: number) => void;
  /** Ends the transfer when it fires. */
  signal?: AbortSignal;
  /** The kind of URLSession on iOS. Left out, the system's background session. */
  sessionType?: FileSystem.FileSystemSessionType;
}

/**
 * PUT a file with the phone's own upload task: the bytes go from the disk to
 * the network without passing through JavaScript, and iOS carries on with them
 * while the app is suspended.
 *
 * Resolves with the server's answer, whatever its status. Rejects with a
 * NoAnswerError when there was none, and with an UploadCancelledError when
 * `signal` ended it.
 */
export async function putFile(url: string, src: string, opts: PutOptions): Promise<FileSystem.FileSystemUploadResult> {
  // Stat the source right before handing it to the native task. expo's
  // `createUploadTask` has no exists check (`uploadAsync` does), its session
  // is a BACKGROUND NSURLSession, and that session throws an uncatchable
  // NSInvalidArgumentException ("Cannot read file at <path>") when the
  // source cannot be opened - which took the whole process down at 01:47
  // one night when a staged copy had been swept under a locked device.
  // A missing file is this item's failure, never the process's.
  //
  // Only for sources inside our own sandbox (the staged and cached copies,
  // which is where the crash came from): a stat on a Photos-library path is
  // not something to trust, and a direct read that fails there already has
  // its copy-and-retry fallback in runner.ts.
  if (inOurStorage(src)) {
    const info = await FileSystem.getInfoAsync(src).catch(() => null);
    if (info && !info.exists) throw sourceMissing(src);
  }
  if (opts.signal?.aborted) throw new UploadCancelledError();

  const task = FileSystem.createUploadTask(
    url,
    src,
    { httpMethod: "PUT", uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT, headers: opts.headers, ...(opts.sessionType !== undefined ? { sessionType: opts.sessionType } : {}) },
    (p) => opts.onSent?.(p.totalBytesSent, p.totalBytesExpectedToSend),
  );
  const cancel = () => { void task.cancelAsync().catch(() => {}); };
  opts.signal?.addEventListener("abort", cancel);
  let res: FileSystem.FileSystemUploadResult | null | undefined;
  try {
    res = await task.uploadAsync();
  } catch (e) {
    if (opts.signal?.aborted) throw new UploadCancelledError();
    // The system repeats the URL in its message, and the query of a one-request
    // upload carries the file's name: that is neither for the screen nor for
    // the words an error is judged by.
    const detail = (e instanceof Error ? e.message : String(e)).split(url).join(url.split("?")[0]);
    throw new NoAnswerError(detail, UNREADABLE.test(detail));
  } finally {
    opts.signal?.removeEventListener("abort", cancel);
  }
  // A cancelled task ends without an answer. One that came in all the same is
  // passed on: the server has done what it says.
  if (res) return res;
  if (opts.signal?.aborted) throw new UploadCancelledError();
  throw new NoAnswerError(t("common.error.uploadFailedStatus", { status: "?" }), false);
}

/** The JSON of an answer, or undefined when its body is something else. */
export function answerJson(res: FileSystem.FileSystemUploadResult): any {
  try {
    return JSON.parse(res.body);
  } catch {
    return undefined;
  }
}

/** The error for a file of ours that is no longer there. */
export function sourceMissing(src: string): NoAnswerError {
  return new NoAnswerError(t("common.error.sourceFileIsMissingOnThisDeviceSrcSlice", { slice: src.slice(0, 16) }), true);
}

/**
 * After a 401: true when there is a new access token to repeat the request
 * with, false when the sign-in is over.
 *
 * A 401 on an upload is almost always the 1-hour access token expiring on the
 * way, not a dead session (the refresh token is good for 60 days). apiRequest
 * repeats those by itself; a native upload task has to do it by hand. `used` is
 * the token the refused request carried: when another upload has renewed it in
 * the meantime, the new one is there already and is not replaced a second time.
 */
export async function renewAccess(used: string | null): Promise<boolean> {
  const now = getAccessToken();
  if (now && now !== used) return true;
  const outcome = await refreshSession();
  // The refresh never reached the server, so the 401 proves nothing. It is the
  // connection that failed, and that is tried again.
  if (outcome === "unavailable") throw new NoAnswerError(t("common.error.networkRequestFailed"), false);
  return outcome === "refreshed";
}
