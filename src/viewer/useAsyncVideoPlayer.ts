import { useEffect } from "react";
import { useVideoPlayer, type VideoPlayer, type VideoSource } from "expo-video";

/**
 * A video player whose source is loaded off the main thread.
 *
 * `useVideoPlayer(source)` builds the asset where it is called. On iOS that
 * is a synchronous round trip to the media service on the main thread, and
 * on a slow phone or a slow link the whole app stood still while it ran:
 * Sentry has "App hanging for at least 2000 ms" inside `VideoAsset.init`
 * from an iPhone 7 Plus and an iPhone 12 Pro, both while a video was opening.
 * The player is created empty instead, and the source handed over with
 * `replaceAsync`, which the library documents as the way to avoid that.
 *
 * One player per mount: a new source replaces what the same player holds.
 */
export function useAsyncVideoPlayer(source: VideoSource, setup?: (player: VideoPlayer) => void): VideoPlayer {
  const player = useVideoPlayer(null, setup);
  // By value: callers build the source object inline on every render.
  const key = JSON.stringify(source ?? null);
  useEffect(() => {
    const p = player as VideoPlayer & { replaceAsync?: (s: VideoSource) => Promise<void> };
    if (typeof p.replaceAsync === "function") {
      // A source that fails to load is reported through the player's status,
      // which the stage already watches; nothing to add here.
      void p.replaceAsync(source).catch(() => {});
    } else if (typeof p.replace === "function") {
      p.replace(source);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, key]);
  return player;
}
