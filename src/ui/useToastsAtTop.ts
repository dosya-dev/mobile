import { useEffect } from "react";
import { useToastStore } from "./toastStore";

/**
 * While the calling screen is mounted, confirmations are drawn `offset`
 * points from the top of the screen instead of above the tab bar. For a
 * screen whose bottom edge is taken; see toastStore.
 *
 * Mounted, not focused: a screen pushed over this one (share, versions)
 * keeps the top too, which is under its own header and clear of its buttons.
 */
export function useToastsAtTop(offset: number): void {
  useEffect(() => {
    useToastStore.setState({ top: offset });
    return () => useToastStore.setState({ top: null });
  }, [offset]);
}
