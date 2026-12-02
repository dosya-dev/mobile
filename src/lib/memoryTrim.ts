import { AppState } from "react-native";
import { Image as ExpoImage } from "expo-image";

/**
 * Hand decoded pictures back when the app leaves the screen.
 *
 * The image loader keeps recently shown bitmaps in memory so a scroll back is
 * instant. That is the right trade while the app is in front; behind another
 * app it is tens to hundreds of MB held for nothing, and on a 4 GB phone it is
 * what gets the app killed first, which the user then pays for as a cold start.
 * The disk cache is untouched, so coming back re-reads from disk, not the
 * network.
 *
 * Returns the unsubscribe, so it can sit in an effect.
 */
export function watchMemoryTrim(): () => void {
  const sub = AppState.addEventListener("change", (state) => {
    if (state !== "background") return;
    void ExpoImage.clearMemoryCache().catch(() => { /* a trim that fails costs nothing */ });
  });
  return () => sub.remove();
}
