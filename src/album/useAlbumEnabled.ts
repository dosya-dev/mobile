import { useWorkspaces } from "@/files/hooks";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { usePermissions } from "@/workspace/usePermissions";

/**
 * Whether Album is open in the active workspace: the admin switch is on
 * (`album_enabled === 1`), the workspace is not end-to-end encrypted, and the
 * caller's role has `access_album`.
 *
 * Unlike usePermissions' can(), this fails CLOSED: the permission map must
 * have arrived and grant it. Album is a new door - showing a row that answers
 * 404 to most workspaces would be worse than showing it a beat late. Same
 * rule as web's useAlbumEnabled.
 */
export function albumEnabledFor(
  ws: { album_enabled?: number; e2ee_mode?: number } | null | undefined,
  permissions: Record<string, boolean> | undefined,
): boolean {
  if (!ws || ws.album_enabled !== 1) return false;
  if (ws.e2ee_mode) return false;
  return permissions?.access_album === true;
}

/**
 * Whether search inside Album Photos is open: Album is open (albumEnabledFor)
 * and the admin switch `album_search_enabled` is on. Fails closed like Album.
 */
export function albumSearchEnabledFor(
  ws: { album_enabled?: number; album_search_enabled?: number; e2ee_mode?: number } | null | undefined,
  permissions: Record<string, boolean> | undefined,
): boolean {
  return albumEnabledFor(ws, permissions) && ws?.album_search_enabled === 1;
}

/**
 * Whether Memories show on Album > Photos: Album is open (albumEnabledFor) and
 * the admin switch `album_memories_enabled` is on. Fails closed like Album; the
 * Memories routes answer 404 `album_memories_not_enabled` otherwise.
 */
export function albumMemoriesEnabledFor(
  ws: { album_enabled?: number; album_memories_enabled?: number; e2ee_mode?: number } | null | undefined,
  permissions: Record<string, boolean> | undefined,
): boolean {
  return albumEnabledFor(ws, permissions) && ws?.album_memories_enabled === 1;
}

/**
 * Whether album share links are open: Album is open (albumEnabledFor) and the
 * admin switch `album_links_enabled` is on. Fails closed like Album; the link
 * routes answer 404 otherwise. Creating a link also needs create_share_links
 * and owner or editor access to the album (checked where the row is drawn).
 */
export function albumLinksEnabledFor(
  ws: { album_enabled?: number; album_links_enabled?: number; e2ee_mode?: number } | null | undefined,
  permissions: Record<string, boolean> | undefined,
): boolean {
  return albumEnabledFor(ws, permissions) && ws?.album_links_enabled === 1;
}

/** The active workspace id, with the same first-workspace fallback as the Files header. */
export function useAlbumWorkspace() {
  const workspaces = useWorkspaces();
  const activeId = useWorkspaceStore((s) => s.activeId) ?? workspaces.data?.[0]?.id ?? null;
  const active = workspaces.data?.find((w) => w.id === activeId) ?? null;
  return { wsId: activeId, workspace: active };
}

export function useAlbumEnabled(): boolean {
  const { workspace: active } = useAlbumWorkspace();
  const { permissions } = usePermissions();
  return albumEnabledFor(active, permissions);
}

export function useAlbumSearchEnabled(): boolean {
  const { workspace: active } = useAlbumWorkspace();
  const { permissions } = usePermissions();
  return albumSearchEnabledFor(active, permissions);
}

export function useAlbumMemoriesEnabled(): boolean {
  const { workspace: active } = useAlbumWorkspace();
  const { permissions } = usePermissions();
  return albumMemoriesEnabledFor(active, permissions);
}

export function useAlbumLinksEnabled(): boolean {
  const { workspace: active } = useAlbumWorkspace();
  const { permissions } = usePermissions();
  return albumLinksEnabledFor(active, permissions);
}

/**
 * The same answer with its wait spelled out, for the Album screen itself:
 * "loading" until both the workspace row and the permission map are in, so a
 * slow network shows a spinner rather than "not available".
 */
export function useAlbumState(): "loading" | "on" | "off" {
  const workspaces = useWorkspaces();
  const { workspace } = useAlbumWorkspace();
  const { permissions, isError } = usePermissions();
  if (!workspace && workspaces.isLoading) return "loading";
  // A permission map that failed to load is a "no" (fail closed), never a spinner forever.
  if (workspace && workspace.album_enabled === 1 && !workspace.e2ee_mode && !permissions && !isError) return "loading";
  return albumEnabledFor(workspace, permissions) ? "on" : "off";
}
