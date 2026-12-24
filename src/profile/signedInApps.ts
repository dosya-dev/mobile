import { useEffect, useState } from "react";
import { getAiConnections, getApiKeys } from "./api";
import type { ApiKeyUse } from "./types";

/** What signs in to the account without its password, and how the choice to end it starts. */
export interface SignedInApps {
  /** API keys that still work. */
  apiKeys: number;
  aiApps: number;
  startsOn: boolean;
}

const DAY = 86_400;
/** A key nobody used for this long may be forgotten. The web asks with the same number. */
const QUIET_AFTER = 30 * DAY;
/** Then the form stops waiting for the lists and leaves the choice to the server. */
const WAIT_MS = 8_000;

/**
 * Working keys decide how the choice starts, as on the web: on when one has
 * gone quiet, off when all are in use, because ending those would only break
 * the owner's own apps. An AI app next to them changes nothing. With AI apps
 * alone it starts on: nobody can see here when one was last used, and
 * connecting it again is one step.
 */
export function signedInApps(
  keys: readonly ApiKeyUse[], aiApps: number, now = Math.floor(Date.now() / 1000),
): SignedInApps {
  const working = keys.filter((k) => k.expires_at === null || k.expires_at > now);
  const quiet = working.some((k) => k.last_used_at === null || now - k.last_used_at > QUIET_AFTER);
  return { apiKeys: working.length, aiApps, startsOn: working.length > 0 ? quiet : aiApps > 0 };
}

async function readSignedInApps(): Promise<SignedInApps | null> {
  try {
    const [keys, connections] = await Promise.all([getApiKeys(), getAiConnections()]);
    return signedInApps(keys, connections.length);
  } catch {
    return null;
  }
}

/**
 * The choice "also sign out apps and API keys" of the password form. The lists
 * are read once `needed` turns true, and again the next time it does.
 */
export function useSignedInApps(needed: boolean) {
  // undefined: not known yet. null: the lists could not be read.
  const [found, setFound] = useState<SignedInApps | null | undefined>(undefined);
  const [choice, setChoice] = useState<boolean | null>(null);

  useEffect(() => {
    if (!needed) return;
    let live = true;
    const timer = setTimeout(() => setFound((f) => (f === undefined ? null : f)), WAIT_MS);
    void readSignedInApps().then((apps) => { if (live) setFound(apps); });
    return () => {
      live = false;
      clearTimeout(timer);
      setFound(undefined);
      setChoice(null);
    };
  }, [needed]);

  return {
    reading: needed && found === undefined,
    apiKeys: found?.apiKeys ?? 0,
    aiApps: found?.aiApps ?? 0,
    /** What to tell the server. Unknown lists: everything ends, as the server does it by itself. */
    signOut: found ? (choice ?? found.startsOn) : true,
    setSignOut: setChoice,
  };
}
