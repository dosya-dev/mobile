import * as SecureStore from "expo-secure-store";

/**
 * "Music's intro was seen in this workspace", one flag per workspace on this
 * phone, set only by its Listen now (or Skip). SecureStore, like Album's
 * first-visit flag (src/album/onboardingState.ts). Keys allow letters, digits
 * and ". - _", which workspace ids keep to.
 */
export const musicIntroSeenKey = (ws: string) => `music.introSeen.${ws.replace(/[^A-Za-z0-9._-]/g, "_")}`;

/** An unreadable flag reads as seen: never trap someone in the intro on a storage error. */
export async function hasSeenMusicIntro(ws: string): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(musicIntroSeenKey(ws))) === "1";
  } catch {
    return true;
  }
}

export async function markMusicIntroSeen(ws: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(musicIntroSeenKey(ws), "1");
  } catch {
    // Shown again next time is the worst case.
  }
}
