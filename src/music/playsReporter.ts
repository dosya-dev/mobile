import TrackPlayer, { Event } from "react-native-track-player";
import { usePlayerStore } from "@/player/playerStore";
import { clearMusicQueue } from "@/player/controller";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { isMusicNotEnabled, recordPlay } from "./api";

/** Seconds of real listening before a start counts as a play (web Music uses the same). */
export const PLAY_THRESHOLD_SECONDS = 30;
/**
 * Progress events arrive every 30 s (ensureSetup). A forward jump larger than
 * this between two events is a seek, not listening, and is not counted.
 */
const MAX_LISTEN_STEP_SECONDS = 45;
/**
 * The last progress event of a track lands up to one interval before its end.
 * A same-track restart from within this distance of the end is a repeat, not
 * a retry echo (a retry reloads mid-track).
 */
const NEAR_END_SECONDS = 35;

/**
 * Reports Music plays: once per track start, after 30 s of real playback, for
 * entries tagged source "music" only.
 *
 * A start is: another index or file, a fresh queue (queueGeneration - so
 * tapping the playing song again counts), or the same track restarting from
 * near its end (repeat-one, a one-song queue on repeat). Pause/resume, seeks
 * and a retry's reload echo of the same track mid-way are not starts.
 *
 * The play is posted to the workspace the track started in, and dropped if
 * the active workspace has changed since. A workspace change also clears a
 * Music queue (its songs and list belong to the workspace that was left), and
 * so does a play the server refuses with music_not_enabled.
 *
 * Returns a function that removes every listener.
 */
export function startPlaysReporter(getWorkspaceId: () => string | null): () => void {
  let startedIndex: number | null = null;
  let startedFileId: string | null = null;
  let startedGeneration = -1;
  let startedWorkspace: string | null = null;
  let lastPosition = 0;
  let duration = 0;
  let listened = 0;
  let reported = false;

  const nearEnd = () => duration > 0 && lastPosition >= duration - NEAR_END_SECONDS;

  const newStart = () => {
    lastPosition = 0;
    duration = 0;
    listened = 0;
    reported = false;
    startedWorkspace = getWorkspaceId();
  };

  const subs = [
    TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, (e) => {
      if (typeof e.index !== "number") {
        // reset / stopAndClear: nothing is playing, nothing carries over.
        startedIndex = null;
        startedFileId = null;
        startedGeneration = -1;
        newStart();
        return;
      }
      const { queue, queueGeneration } = usePlayerStore.getState();
      const fileId = queue[e.index]?.fileId ?? null;
      const same = e.index === startedIndex && fileId === startedFileId && queueGeneration === startedGeneration;
      if (same && !nearEnd()) return;
      startedIndex = e.index;
      startedFileId = fileId;
      startedGeneration = queueGeneration;
      newStart();
    }),
    TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, (e) => {
      const { queue, index } = usePlayerStore.getState();
      const track = queue[index];
      if (!track || track.source !== "music") return;
      if (track.fileId !== startedFileId) return;
      // Repeat-one without a track-change event: back to the top from the end.
      if (e.position < lastPosition && nearEnd()) {
        const ws = startedWorkspace;
        newStart();
        startedWorkspace = ws;
      }
      if (e.duration > 0) duration = e.duration;
      const step = e.position - lastPosition;
      lastPosition = e.position;
      if (reported) return;
      if (step > 0 && step <= MAX_LISTEN_STEP_SECONDS) listened += step;
      if (listened < PLAY_THRESHOLD_SECONDS) return;
      const ws = startedWorkspace;
      if (!ws || getWorkspaceId() !== ws) return;
      reported = true;
      void recordPlay(ws, track.fileId, track.listId ?? null).catch((err) => {
        // Music was turned off for this workspace (or this role) mid-session:
        // its queue stops, the same as on a workspace switch.
        if (isMusicNotEnabled(err)) void clearMusicQueue().catch(() => {});
      });
    }),
  ];

  const unsubscribeWorkspace = useWorkspaceStore.subscribe((s, prev) => {
    if (s.activeId === prev.activeId) return;
    // Serialized in the controller: runs after a start still in flight.
    void clearMusicQueue().catch(() => {});
  });

  return () => {
    for (const s of subs) s.remove();
    unsubscribeWorkspace();
  };
}
