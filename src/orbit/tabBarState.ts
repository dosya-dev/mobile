import { create } from "zustand";

/**
 * What the tabs navigator's bar knows that the bar over root-stack screens
 * (RootTabBar) needs: which tab is in front, and how tall the bar is.
 *
 * `barHeight` starts at a close estimate (indicator, label and paddings, with
 * no bottom inset) and is replaced by the measured value on first layout, which
 * happens on the tabs screen before anything can be pushed over it.
 */
export const useTabBarState = create<{ activeTab: string; barHeight: number }>(() => ({
  activeTab: "(files)",
  barHeight: 66,
}));
