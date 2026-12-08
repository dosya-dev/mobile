import { ensureI18n } from "@/lib/i18n";
import { useAuthStore } from "@/auth/authStore";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { isAppLockEngaged } from "@/auth/appLockSession";

/**
 * Cold-launch entry point for the CarPlay scene: restore the session from
 * SecureStore exactly like a normal app launch does, before any incar API
 * call. `authStore.hydrate()` never throws — an unreadable/absent store
 * resolves to a "signedOut" state rather than rejecting. The workspace store
 * (apps/mobile/src/files/workspaceStore.ts) hydrates independently — it's
 * its own SecureStore-backed record of the last-active workspace, not part
 * of the auth session — so a signed-in CarPlay cold launch needs both, or
 * `activeId` reads as null even for a user who has an active workspace.
 *
 * "locked": signed in, but App lock is holding the session closed (a PIN is
 * set and has not been entered in this process, or the phone app has been
 * away past "Lock after"). The in-car surfaces must then show and play
 * nothing: the lock covers every surface that spends the stored session, not
 * only the React tree (Strix 2026-12-01, F51). Checked here so every caller,
 * present and future, inherits it.
 */
export type CarPlaySessionState = "signed-in" | "signed-out" | "locked";

export async function hydrateForCarPlay(): Promise<CarPlaySessionState> {
  // The CarPlay scene can launch with no React tree; its templates need the language first.
  await ensureI18n();
  await useAuthStore.getState().hydrate();
  if (useAuthStore.getState().status !== "signedIn") return "signed-out";
  if (await isAppLockEngaged()) return "locked";
  const ws = useWorkspaceStore.getState();
  if (!ws.hydrated) await ws.hydrate();
  return "signed-in";
}
