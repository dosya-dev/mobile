import * as StoreReview from "expo-store-review";
import { getItem, setItem } from "@/lib/keychain";

/**
 * The store's own rating sheet, asked for at a moment the app has just done
 * its job: a backup run that finished in front of the user with nothing
 * failed. Never on launch and never after an error.
 *
 * The OS decides whether the sheet really shows (iOS caps it at three a year
 * and shows nothing in TestFlight), so this only limits how often we ask.
 */

/** Keychain entry: `{"successes": <count>, "askedAt": <ms since epoch, or null>}`. */
export const REVIEW_PROMPT_KEY = "dosya.reviewPrompt";
/** Clean runs before the first ask. The first one is still setup; the second proves it works. */
export const REVIEW_MIN_SUCCESSES = 2;
/** At most one ask in this window. */
export const REVIEW_COOLDOWN_MS = 120 * 24 * 60 * 60 * 1000;

interface State {
  successes: number;
  askedAt: number | null;
}

async function read(): Promise<State> {
  try {
    const raw = await getItem(REVIEW_PROMPT_KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<State>;
      return {
        successes: typeof v.successes === "number" && v.successes > 0 ? v.successes : 0,
        askedAt: typeof v.askedAt === "number" ? v.askedAt : null,
      };
    }
  } catch {
    /* unreadable or corrupt: start again from zero */
  }
  return { successes: 0, askedAt: null };
}

/**
 * Records one clean, user-visible backup run and asks for a rating when the
 * rules allow it. Resolves true when the sheet was requested. Never throws.
 */
export async function noteBackupSuccess(now: number = Date.now()): Promise<boolean> {
  try {
    const state = await read();
    state.successes += 1;
    const due =
      state.successes >= REVIEW_MIN_SUCCESSES &&
      (state.askedAt === null || now - state.askedAt >= REVIEW_COOLDOWN_MS);
    const ask = due && (await StoreReview.isAvailableAsync());
    // Stamped before the request: a sheet that throws must not be retried on
    // every following run.
    if (ask) state.askedAt = now;
    await setItem(REVIEW_PROMPT_KEY, JSON.stringify(state));
    if (!ask) return false;
    await StoreReview.requestReview();
    return true;
  } catch {
    return false;
  }
}
