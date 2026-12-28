import * as FileSystem from "expo-file-system/legacy";
import { apiRequest, API_BASE_URL } from "@/api";
import { ApiError } from "@/api/errors";
import { getAccessToken } from "@/auth/authStore";
import type { UploadItem } from "@/upload/types";
import { UploadCancelledError, UploadWindowClosedError } from "@/upload/cancel";
import { getPartsInFlight } from "@/upload/pacing";
import { putFile, renewAccess } from "@/upload/putFile";
import { sourceTimeHeaders } from "@/upload/sourceTime";
import { UploadHttpError } from "@/upload/uploadError";
import { t } from "@/lib/i18n";
import { copyRange } from "../../modules/dosya-media-extras";

const B64 = FileSystem.EncodingType.Base64;

export interface PartPlan {
  partNumber: number; // 1-indexed (server requires >= 1)
  position: number;
  length: number;
}

export function planParts(fileSize: number, partSize: number): PartPlan[] {
  const parts: PartPlan[] = [];
  let n = 1;
  for (let pos = 0; pos < fileSize; pos += partSize) {
    parts.push({ partNumber: n, position: pos, length: Math.min(partSize, fileSize - pos) });
    n += 1;
  }
  return parts;
}

export function remainingParts(plan: PartPlan[], uploadedPartNumbers: number[]): PartPlan[] {
  const done = new Set(uploadedPartNumbers);
  return plan.filter((p) => !done.has(p.partNumber));
}

interface ResumableInit {
  ok: true;
  session_id: string;
  upload_url: string;
  resumable: {
    part_size: number;
    total_parts: number;
    part_upload_url: string;
    complete_url: string;
    status_url: string;
    parallel_parts?: boolean;
  } | null;
}
interface StatusResponse {
  ok: true;
  status?: string;
  uploaded_parts: number[];
  total_parts: number | null;
  /** The stored file, once the upload is complete. Not from an older server. */
  file_id?: string | null;
}
interface CompleteResponse { ok: true; file: { id: string } }

// A durable, JSON-serializable snapshot of the server-side multipart session.
// Persisted in the ledger (backup_assets.mp_session) so a killed/failed
// upload can resume against the SAME session on the next run instead of
// calling /api/upload/init again (which would orphan the prior session
// server-side and restart the part count from zero).
export interface ResumableSession {
  sessionId?: string;
  /**
   * The size the session was opened with, which the parts are cut by. The
   * item's own can be missing or wrong. Absent on sessions stored before it was
   * recorded, which were opened with the item's.
   */
  fileSize?: number;
  partSize: number;
  partUploadUrl: string;
  statusUrl: string;
  completeUrl: string;
  /**
   * The server prepared the upload when it opened the session, so its parts may
   * go up in any order. Without it the first part does that, and has to be up
   * before any other is sent.
   */
  parallelParts?: boolean;
}

/** PUT one staged part, renewing the sign-in once if it has run out. */
async function sendPart(partUploadUrl: string, partNumber: number, file: string, signal?: AbortSignal): Promise<void> {
  let token: string | null = null;
  const attempt = () => {
    // Read for each part: a long video outlives the access token, which is
    // good for an hour.
    token = getAccessToken();
    return putFile(`${API_BASE_URL}${partUploadUrl}/${partNumber}`, file, {
      headers: {
        "Content-Type": "application/octet-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal,
    });
  };
  let res = await attempt();
  if (res.status === 401 && (await renewAccess(token))) res = await attempt();
  if (res.status >= 400) {
    // Carries the status so the controller's transient rule (a 5xx on one
    // part of a 13-part video is retried instead of failing the whole file
    // permanently) does not depend on the wording, which is translated.
    throw new UploadHttpError(
      t("common.error.partPartNumberUploadFailedStatus", { partNumber: String(partNumber), status: String(res.status) }),
      res.status,
    );
  }
}

export async function uploadResumable(
  item: UploadItem,
  workspaceId: string,
  onProgress: (p: number) => void,
  opts?: {
    savedSession?: ResumableSession | null;
    onSession?: (s: ResumableSession) => Promise<void>;
    /** Ends the upload when it fires (see cancel.ts). The session stays good, so a later try can go on from the parts that are up. */
    signal?: AbortSignal;
    /** Date.now() past which no further part is started, read before each one. Parts on their way still finish; the session stays good. */
    deadlineAt?: () => number;
  },
): Promise<string> {
  const signal = opts?.signal;
  if (signal?.aborted) throw new UploadCancelledError();
  let session: ResumableSession;
  if (opts?.savedSession) {
    // Reusing a session persisted from a prior (killed/failed) run - skip
    // init entirely so we don't spawn a second server-side session.
    session = opts.savedSession;
  } else {
    const init = await apiRequest<ResumableInit>("/api/upload/init", {
      method: "POST",
      body: { workspace_id: workspaceId, file_name: item.name, file_size: item.size, mime_type: item.mime, folder_id: item.folderId },
    });
    if (!init.resumable) {
      throw new Error(t("common.error.serverDidNotReturnAResumableSessionForALargeFile"));
    }
    session = {
      sessionId: init.session_id,
      fileSize: item.size,
      partSize: init.resumable.part_size,
      partUploadUrl: init.resumable.part_upload_url,
      statusUrl: init.resumable.status_url,
      completeUrl: init.resumable.complete_url,
      ...(init.resumable.parallel_parts === true ? { parallelParts: true } : {}),
    };
    // Persist BEFORE uploading any part so a crash mid-upload still has a
    // saved session to resume against on the next run.
    await opts?.onSession?.(session);
  }

  const { partSize, partUploadUrl, statusUrl, completeUrl, parallelParts } = session;
  const plan = planParts(session.fileSize ?? item.size, partSize);

  // Resume: skip parts already stored server-side (idempotent parts also make
  // re-PUT safe, but skipping saves the bytes).
  let uploaded: number[] = [];
  let prepared = false;
  try {
    const status = await apiRequest<StatusResponse>(statusUrl, { method: "GET" });
    // The file is stored, and only the answer that said so was lost.
    if (status.status === "complete" && status.file_id) {
      onProgress(1);
      return status.file_id;
    }
    uploaded = status.uploaded_parts ?? [];
    // Not from the stored session alone: after a day without a part the server
    // drops what it had prepared, and the first part has to do it again. It
    // calls such a session failed; one that waits for its first part is pending.
    prepared = parallelParts === true && status.status === "pending";
  } catch (e) {
    // The server forgets a session a week after its last part. Whoever can
    // store a new one starts over: the backup would come back to this one on
    // every run, only to fail.
    if (opts?.savedSession && opts.onSession && e instanceof ApiError && e.status === 404) {
      return uploadResumable(item, workspaceId, onProgress, { ...opts, savedSession: null });
    }
    // Parts of a stored session may be up, and without an answer nobody knows
    // which. Sending all of them again is what the session is stored to avoid,
    // so this try ends here and the next one asks again. Only a server that
    // does not know the session gets to say so to the parts.
    if (opts?.savedSession && !(e instanceof ApiError && e.status === 404)) throw e;
    // Opened a moment ago: no parts yet.
  }

  const remaining = remainingParts(plan, uploaded);
  // Counted by the plan: a part the server lists twice is one part.
  let up = plan.length - remaining.length;
  // Backup ids embed the iOS Photos id ("<UUID>/L0/001"). Its slashes would
  // put the part file in directories that do not exist and fail the write, so
  // the id is flattened the same way runner.ts names its cache copy.
  const tmpKey = item.id.replace(/[^a-zA-Z0-9]/g, "_");

  const running = new Set<Promise<void>>();
  const failures: unknown[] = [];
  // One part failed for good, or nobody wants the file any more: those on their
  // way may end, but no other is started.
  const over = () => failures.length > 0 || signal?.aborted === true;
  const atOnce = () => (up === 0 && !prepared ? 1 : getPartsInFlight(item.id.startsWith("bk_")));

  /** Put the bytes of one part in a file of their own. False when the upload is over by then, and the part is not to be sent. */
  const stage = async (part: PartPlan, file: string): Promise<boolean> => {
    // Natively where the build can (see copyRange): the part goes from file
    // to file. Otherwise as a base64 string through JavaScript, which costs
    // several times the part's size in memory while it passes: that one waits
    // until no other part is on its way.
    if (!(await copyRange(item.uri, part.position, part.length, file))) {
      await Promise.all(running);
      if (over()) return false;
      const b64 = await FileSystem.readAsStringAsync(item.uri, { encoding: B64, position: part.position, length: part.length });
      await FileSystem.writeAsStringAsync(file, b64, { encoding: B64 });
    }
    return !over();
  };

  /** Send a part that is staged, and delete its file. Never throws: what went wrong is kept in `failures`. */
  const send = async (part: PartPlan, file: string, staged: boolean): Promise<void> => {
    try {
      if (!staged) return;
      await sendPart(partUploadUrl, part.partNumber, file, signal);
      up += 1;
      onProgress(up / plan.length);
    } catch (e) {
      failures.push(e);
    } finally {
      // Whatever became of the part, its file goes. One that can not be
      // deleted is no reason to fail the upload.
      await FileSystem.deleteAsync(file, { idempotent: true }).catch(() => {});
    }
  };

  let outOfTime = false;
  for (const part of remaining) {
    while (running.size >= atOnce()) await Promise.race(running);
    if (over()) break;
    if (opts?.deadlineAt && Date.now() >= opts.deadlineAt()) { outOfTime = true; break; }
    const file = `${FileSystem.cacheDirectory}bk_part_${tmpKey}_${part.partNumber}`;
    const staged = await stage(part, file).catch((e: unknown) => { failures.push(e); return false; });
    const sending: Promise<void> = send(part, file, staged).finally(() => { running.delete(sending); });
    running.add(sending);
  }
  await Promise.all(running);
  if (signal?.aborted) throw new UploadCancelledError();
  if (failures.length > 0) throw failures[0];
  if (outOfTime) throw new UploadWindowClosedError();

  let done: CompleteResponse;
  try {
    done = await apiRequest<CompleteResponse>(completeUrl, {
      method: "POST",
      headers: sourceTimeHeaders(item),
    });
  } catch (e) {
    // The server lists the parts of a stored session, but has thrown them away:
    // there was no room for the file when it was to be put together, or no
    // permission. Only the completion tells. As above, whoever can store a new
    // session starts over, once: the new one is not a stored one. A server that
    // is only busy keeps the parts and does not say this.
    if (opts?.savedSession && opts.onSession && e instanceof ApiError && e.status === 404 && e.code === "upload_session_gone") {
      return uploadResumable(item, workspaceId, onProgress, { ...opts, savedSession: null });
    }
    throw e;
  }
  return done.file?.id ?? "";
}
