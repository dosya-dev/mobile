import { create } from "zustand";

/**
 * Lets a screen open the + sheet (OrbitSheet) that lives in the tab bar, e.g.
 * the empty folder's "Add files" button. A counter, not an open flag: the tab
 * bar keeps its own open state and only reacts to a new request, so nothing
 * here can leave the sheet stuck open.
 */
export const useOrbitSheetRequest = create<{ requests: number; request: () => void }>((set) => ({
  requests: 0,
  request: () => set((s) => ({ requests: s.requests + 1 })),
}));
