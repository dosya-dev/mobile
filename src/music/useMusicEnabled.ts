import { useWorkspaces } from "@/files/hooks";
import { useWorkspaceStore } from "@/files/workspaceStore";
import type { Workspace } from "@/files/types";
import { usePermissions } from "@/workspace/usePermissions";

/**
 * Whether Music is open in the active workspace: the admin switch is on
 * (`music_enabled === 1`), the workspace is not end-to-end encrypted (the
 * server cannot read tags it cannot decrypt), and the caller's role has
 * `access_music`. Fails CLOSED: the permission map must have arrived and grant
 * it. Same rule as web's useMusicEnabled and mobile's Album gate.
 */
export function musicEnabledFor(
  ws: Pick<Workspace, "music_enabled" | "e2ee_mode"> | null | undefined,
  permissions: Record<string, boolean> | undefined,
): boolean {
  if (!ws || ws.music_enabled !== 1) return false;
  if (ws.e2ee_mode) return false;
  return permissions?.access_music === true;
}

/** The active workspace id, with the same first-workspace fallback as the Files header. */
export function useMusicWorkspace(): string | null {
  const workspaces = useWorkspaces();
  return useWorkspaceStore((s) => s.activeId) ?? workspaces.data?.[0]?.id ?? null;
}

function useActive() {
  const workspaces = useWorkspaces();
  const wsId = useMusicWorkspace();
  return { workspaces, workspace: workspaces.data?.find((w) => w.id === wsId) ?? null };
}

export function useMusicEnabled(): boolean {
  const { workspace } = useActive();
  const { permissions } = usePermissions();
  return musicEnabledFor(workspace, permissions);
}

/** The same answer with its wait spelled out: "loading" until the workspace row and permission map are in. */
export function useMusicState(): "loading" | "on" | "off" {
  const { workspaces, workspace } = useActive();
  const { permissions, isError } = usePermissions();
  if (!workspace && workspaces.isLoading) return "loading";
  if (workspace && workspace.music_enabled === 1 && !workspace.e2ee_mode && !permissions && !isError) return "loading";
  return musicEnabledFor(workspace, permissions) ? "on" : "off";
}
