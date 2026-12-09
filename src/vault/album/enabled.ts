import { useWorkspaces } from "@/files/hooks";
import type { Workspace } from "@/files/types";
import { useVault, type KnownSpace } from "../store";

/**
 * Whether Album in Vault (B3) is on for a Space: its scope workspace (the
 * workspace its bytes are stored under) is in the caller's workspace list
 * with BOTH admin switches on, `album_enabled` and `album_vault_enabled`.
 *
 * An unscoped Space is off. `e2ee_mode` and `access_album` are deliberately
 * not checked: Spaces live in normal workspaces and Vault has no role gate.
 * Fails closed while the workspace list has not arrived.
 */
export function albumVaultEnabledFor(
  space: Pick<KnownSpace, "globalWorkspaceId"> | null | undefined,
  workspaces: Pick<Workspace, "id" | "album_enabled" | "album_vault_enabled">[] | null | undefined,
): boolean {
  const scope = space?.globalWorkspaceId;
  if (!scope || !workspaces) return false;
  const ws = workspaces.find((w) => w.id === scope);
  return !!ws && ws.album_enabled === 1 && ws.album_vault_enabled === 1;
}

export function useAlbumVaultEnabled(spaceId: string | null | undefined): boolean {
  const space = useVault((s) => (spaceId ? s.spaces.find((sp) => sp.id === spaceId) : undefined));
  const workspaces = useWorkspaces();
  return albumVaultEnabledFor(space, workspaces.data);
}
