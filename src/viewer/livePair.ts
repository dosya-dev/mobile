import { travellingVideoId, type LivePairFields } from "@/files/livePhotos";

/** The pair keys of the file on screen, from one of the two places that name them. */
export interface PairSource {
  file: LivePairFields;
  /** When the server said so. 0: not known, older than anything with a time. */
  readAt: number;
  /** Something was moved, deleted or renamed here since. */
  outdated: boolean;
}

export interface CurrentPair {
  /** What the photo plays: the newest answer there is. */
  playsVideoId: string | null;
  /** What goes along when the photo is moved, copied or deleted. */
  videoId: string | null;
  /** False when that answer is from before a change made here, or none has come yet: read the record before acting on it. */
  known: boolean;
}

/**
 * The list row the viewer was opened from and the file's own record can
 * disagree about a Live Photo, in both directions: the video was moved away
 * or came later. The newer of them is right. One that leaves the key out (a
 * record kept from an older server, a search row, a saved copy) says nothing.
 */
export function currentPair(record: PairSource | null, row: PairSource | null): CurrentPair {
  const says = [record, row].filter((s): s is PairSource => !!s && s.file.live_video_id !== undefined);
  const newest = says.length === 2 && says[1].readAt > says[0].readAt ? says[1] : says[0];
  if (!newest) return { playsVideoId: null, videoId: null, known: record !== null && !record.outdated };
  return { playsVideoId: newest.file.live_video_id || null, videoId: travellingVideoId(newest.file), known: !newest.outdated };
}
