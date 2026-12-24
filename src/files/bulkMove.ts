import type { T } from "@/i18n/translator";
import { moveFile as apiMoveFile, moveFolder as apiMoveFolder } from "./mutations";
import { mostCommon, type MoveItems } from "./dragMove";
import { travellingVideoId, type LivePairFields } from "./livePhotos";
import { isAlreadyThere, sendMove } from "./moveAnswers";

/**
 * Run a per-item async task across a selection with bounded concurrency.
 *
 * Ported from apps/web/src/lib/bulk-run.ts. One request per item in a `for`
 * loop makes a 50-item move 50 round trips end to end; unbounded Promise.all
 * opens one socket per item and trips rate limiting. This keeps a fixed
 * number in flight. A rejected task is counted, never thrown.
 */
export interface BulkResult<R> {
  ok: number;
  fail: number;
  /** Per-input results in input order; `null` where the task rejected. */
  results: (R | null)[];
}

export const BULK_CONCURRENCY = 4;

export async function runBulk<T, R>(
  items: readonly T[],
  task: (item: T, index: number) => Promise<R>,
  limit: number = BULK_CONCURRENCY,
): Promise<BulkResult<R>> {
  const results: (R | null)[] = new Array(items.length).fill(null);
  let ok = 0;
  let fail = 0;
  if (items.length === 0) return { ok, fail, results };
  const width = Math.max(1, Math.min(limit, items.length));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await task(items[i], i);
        ok++;
      } catch {
        fail++;
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return { ok, fail, results };
}

export interface MoveOutcome {
  ok: number;
  fail: number;
  /** What the server said for each refused item, so the toast can say why. */
  reasons: string[];
  /** Live Photo videos that stayed behind although their photo went. Outside the counts, like every twin. */
  videosLeft: number;
  /** What the server said for each of those. */
  videoReasons?: string[];
}

export interface MoveDeps {
  moveFile: (id: string, folderId: string | null) => Promise<unknown>;
  moveFolder: (id: string, parentId: string | null) => Promise<unknown>;
}

const liveDeps: MoveDeps = { moveFile: apiMoveFile, moveFolder: apiMoveFolder };

/** A Live Photo video and the still it belongs to, where the caller knows it. */
export interface Twin { id: string; still?: string }

/**
 * The Live Photo videos a selection carries along: the twin of every selected
 * still that is not itself selected. The grid collapses a twin under its
 * still, so the twin's own row is usually not in the selection. Computed where
 * the listing is (the browser) and handed to moveItems as `twins`, because
 * the destination picker has no listing to look them up in.
 */
export function liveTwins(files: readonly LivePairFields[], selected: ReadonlySet<string>): { id: string; still: string }[] {
  return files.flatMap((f) => {
    const video = selected.has(f.id) ? travellingVideoId(f) : null;
    return video && !selected.has(video) ? [{ id: video, still: f.id }] : [];
  });
}

/** The same, for a caller that only needs the ids: each video once. */
export function liveTwinIds(files: readonly LivePairFields[], selected: ReadonlySet<string>): string[] {
  return [...new Set(liveTwins(files, selected).map((tw) => tw.id))];
}

/**
 * Move files and folders to `destFolderId` (null = workspace root), the way
 * the web page's bulk move does: one PUT per item, twins carried along but
 * kept out of the counts, every refusal recorded with its message.
 *
 * A photo that is in the folder already may be there since an earlier try
 * whose answer was lost, with its video still behind. So its video is sent
 * all the same: when it goes, that photo's move is finished and counts as one;
 * when it is there too, nothing had to move and the refusal stands.
 */
export async function moveItems(
  items: MoveItems,
  destFolderId: string | null,
  twins: readonly Twin[],
  deps: MoveDeps = liveDeps,
): Promise<MoveOutcome> {
  const reasons: string[] = [];
  const noting = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => {
    try {
      await fn(...a);
    } catch (e) {
      if (e instanceof Error && e.message) reasons.push(e.message);
      throw e;
    }
  };
  const send = (id: string) => sendMove(() => deps.moveFile(id, destFolderId));
  const paired = new Set(twins.flatMap((tw) => (tw.still ? [tw.still] : [])));
  const there = new Map<string, Error>();
  const fileRes = await runBulk(items.fileIds, (id) => noting(async () => {
    try {
      await send(id);
    } catch (e) {
      if (!paired.has(id) || !isAlreadyThere(e)) throw e;
      there.set(id, e as Error);
    }
    return true;
  })());
  // A video goes where its photo went. When the photo was refused it stays too:
  // moved alone, it would pair up with the photo that has its name over there.
  const refused = new Set(items.fileIds.filter((_, i) => fileRes.results[i] === null));
  const follow = new Set(twins.filter((tw) => !tw.still || !refused.has(tw.still)).map((tw) => tw.id));
  const videoReasons: string[] = [];
  let videosLeft = 0;
  const went = new Set<string>();
  await runBulk([...follow], async (id) => {
    try {
      await send(id);
      went.add(id);
    } catch (e) {
      if (isAlreadyThere(e)) return;
      videosLeft++;
      if (e instanceof Error && e.message) videoReasons.push(e.message);
    }
  });
  for (const tw of twins) if (tw.still && went.has(tw.id)) there.delete(tw.still);
  for (const e of there.values()) if (e.message) reasons.push(e.message);
  const folderRes = await runBulk(items.folderIds, (id) => noting(deps.moveFolder)(id, destFolderId));
  return {
    ok: fileRes.ok - there.size + folderRes.ok,
    fail: fileRes.fail + there.size + folderRes.fail,
    reasons, videosLeft,
    ...(videoReasons.length ? { videoReasons } : {}),
  };
}

/** The toast for a finished move, with web's wording, and a line for videos that stayed behind, with the reason most of them were given. */
export function describeMoveOutcome(outcome: MoveOutcome, t: T): { message: string; kind: "success" | "error" } {
  const items = describeMovedItems(outcome, t);
  if (outcome.videosLeft === 0) return items;
  // Lines of their own: a server's reason ends without a full stop.
  const left = t("files.error.countLivePhotoVideosCouldNotBeMoved", { count: outcome.videosLeft });
  return { message: withReason(`${items.message}\n${left}`, mostCommon(outcome.videoReasons ?? [])), kind: "error" };
}

/** What happened to a video, and under it why, in the server's own sentence. */
export const withReason = (message: string, reason: string | null | undefined): string => (reason ? `${message}\n${reason}` : message);

function describeMovedItems(outcome: MoveOutcome, t: T): { message: string; kind: "success" | "error" } {
  const { ok, fail } = outcome;
  if (fail === 0) return { message: t("files.feedback.okPluralOneItemOtherItemsMoved", { ok }), kind: "success" };
  const reason = mostCommon(outcome.reasons) ?? t("files.error.theFileCouldNotBeMoved");
  if (ok === 0 && fail === 1) return { message: reason, kind: "error" };
  return { message: t("files.error.okMovedFailNotMovedReason", { ok, fail, reason }), kind: "error" };
}
