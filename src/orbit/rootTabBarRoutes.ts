/**
 * Which root-stack screens keep the bottom bar.
 *
 * Folders and files live inside the Files tab, so its bar never left. Every
 * other screen (Deleted, Shared, Search, the Settings pages...) is pushed on
 * the ROOT stack, over the whole tabs navigator, and used to cover the bar -
 * two taps into the app the way to the other tabs was gone. Those screens now
 * get the same bar drawn over them (RootTabBar).
 *
 * Left without it, on purpose:
 *   - the tabs themselves and the signed-out screens (they are not "over" the tabs)
 *   - full-bleed surfaces: the player, the book reader, the text editor
 *   - modals (upgrade), which already read as a layer above the app
 *   - the destination pickers: one task with its own confirm bar at the bottom;
 *     a tab bar under it would offer a way out that silently drops the move
 *   - send-to-computer, for the same reason: leaving it stops the transfer
 *   - a share link opened from outside, and the two device-gate screens
 */
const WITHOUT_BAR = new Set([
  "(tabs)", "(auth)", "auth",
  "player", "editor", "upgrade",
  "pick-destination", "pick-archive-destination", "save-to", "send-to-computer",
  "s", "vault-diagnostics", "personas-parity",
]);

/** `segments` as expo-router's useSegments() reports them. */
export function showsRootTabBar(segments: readonly string[]): boolean {
  const first = segments[0];
  if (!first) return false;
  if (WITHOUT_BAR.has(first)) return false;
  // /file/[id]/read is the book reader (full-bleed); /file/[id]/archive is a list.
  if (first === "file" && segments[2] === "read") return false;
  return true;
}

/** The same question for a root Stack route name ("trash", "shares/index", "file/[id]/read"). */
export function routeShowsRootTabBar(routeName: string): boolean {
  return showsRootTabBar(routeName.split("/"));
}
