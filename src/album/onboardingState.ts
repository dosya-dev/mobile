import * as SecureStore from "expo-secure-store";

/**
 * "Album's first visit was shown in this workspace", one flag per workspace on
 * this phone. SecureStore, like the app's other first-run flags
 * (src/onboarding/onboardingState.ts). Keys allow letters, digits and ". - _",
 * which workspace ids keep to.
 */
export const albumOnboardedKey = (ws: string) => `album.onboarded.${ws.replace(/[^A-Za-z0-9._-]/g, "_")}`;

/** An unreadable flag reads as seen: never trap someone in the intro on a storage error. */
export async function hasSeenAlbumOnboarding(ws: string): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(albumOnboardedKey(ws))) === "1";
  } catch {
    return true;
  }
}

export async function markAlbumOnboarded(ws: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(albumOnboardedKey(ws), "1");
  } catch {
    // Shown again next time is the worst case.
  }
}

/**
 * Workspaces where Album has already opened its intro (or the People step on
 * its own) since the app started. In memory on purpose: the People step comes
 * back on its own at most once per launch while Personas still needs setting
 * up, never more.
 */
const peopleShownThisLaunch = new Set<string>();

/** True the first time it is called for a workspace in this launch. */
export function claimAlbumPeopleStep(ws: string): boolean {
  if (peopleShownThisLaunch.has(ws)) return false;
  peopleShownThisLaunch.add(ws);
  return true;
}

/** Tests only: start a fresh "launch". */
export function resetAlbumPeopleStepLaunch(): void {
  peopleShownThisLaunch.clear();
}
