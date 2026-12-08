import { useEffect, useRef } from "react";
import { clearMusicQueue } from "@/player/controller";
import { useMusicState } from "./useMusicEnabled";

/**
 * Renders nothing. When Music goes from on to off in the active workspace
 * (the admin switch, a role change), a Music queue that is playing stops:
 * its songs and lists are no longer the user's to listen to. "loading" in
 * between (a refetch) is neither, so it changes nothing. A workspace switch
 * is handled by the plays reporter.
 */
export function MusicOffWatcher() {
  const state = useMusicState();
  const wasOn = useRef(false);
  useEffect(() => {
    if (state === "on") wasOn.current = true;
    else if (state === "off" && wasOn.current) {
      wasOn.current = false;
      void clearMusicQueue().catch(() => {});
    }
  }, [state]);
  return null;
}
