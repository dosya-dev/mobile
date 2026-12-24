import { useCallback } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useVault } from "../store";

/**
 * Whether the active storage workspace has this Space, as the Vault's front
 * screen lists them: its own ones, the shared ones and the ones in no
 * workspace. A screen of any other Space was left in the Vault's stack by a
 * switch on another tab: it draws and opens nothing, and goes back to the
 * front screen as soon as somebody looks at it.
 */
export function useSpaceHere(spaceId: string): boolean {
  const router = useRouter();
  const space = useVault((s) => s.spaces.find((sp) => sp.id === spaceId));
  const active = useWorkspaceStore((s) => s.activeId);
  // Not in this phone's list (a deep link), or no workspace chosen yet: nothing says it belongs elsewhere.
  const here = !space || space.shared || !space.globalWorkspaceId || !active || space.globalWorkspaceId === active;
  useFocusEffect(
    useCallback(() => {
      if (!here) router.dismissTo("/vault");
    }, [here, router]),
  );
  return here;
}
