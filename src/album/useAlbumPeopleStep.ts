import { useMemo } from "react";
import { usePersonasEngine } from "@/personas/device/engine-host";

/**
 * What the Album intro's People step shows in this workspace on this phone:
 * - "setup": Personas cannot run yet (off, no Vault passphrase yet, or Vault
 *   locked: `locked`). Until the Vault passphrase is set the step always
 *   shows, and it sends people to /personas, whose first run sets it up.
 * - "faces": Personas is ready and found `count` people (at least one).
 * - "none": nothing to show (no Personas user here, an engine error, or ready
 *   with nobody found).
 * null while the engine is still starting.
 */
export type AlbumPeopleStep =
  | { mode: "none" }
  | { mode: "setup"; locked: boolean }
  | { mode: "faces"; count: number };

export function useAlbumPeopleStep(wsId: string): AlbumPeopleStep | null {
  const { engine, status, error } = usePersonasEngine(wsId);
  return useMemo<AlbumPeopleStep | null>(() => {
    // No engine means no signed-in Personas user here: nobody to show.
    if (error || !engine) return { mode: "none" };
    if (!status) return null;
    if (status.state !== "ready") return { mode: "setup", locked: status.state === "needs_unlock" };
    try {
      const count = engine.listPersonas().length;
      return count > 0 ? { mode: "faces", count } : { mode: "none" };
    } catch {
      return { mode: "none" };
    }
  }, [engine, status, error]);
}
