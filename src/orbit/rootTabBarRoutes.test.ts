import { routeShowsRootTabBar, showsRootTabBar } from "./rootTabBarRoutes";

describe("which root screens keep the bottom bar", () => {
  it("keeps it on the screens pushed over the tabs", () => {
    for (const s of [["trash"], ["shares"], ["shares", "[id]"], ["search"], ["profile"], ["notifications"], ["file", "[id]", "archive"], ["personas", "[id]"]]) {
      expect(showsRootTabBar(s)).toBe(true);
    }
  });

  it("leaves the tabs and the signed-out screens to themselves", () => {
    expect(showsRootTabBar(["(tabs)", "(files)"])).toBe(false);
    expect(showsRootTabBar(["(auth)", "login"])).toBe(false);
    expect(showsRootTabBar(["auth", "callback"])).toBe(false);
    expect(showsRootTabBar([])).toBe(false);
  });

  it("stays off full-bleed surfaces, modals and the destination pickers", () => {
    for (const s of [["player"], ["editor"], ["upgrade"], ["file", "[id]", "read"], ["pick-destination"], ["pick-archive-destination"], ["save-to"], ["send-to-computer"], ["s", "[token]"]]) {
      expect(showsRootTabBar(s)).toBe(false);
    }
  });

  it("answers the same for a Stack route name", () => {
    expect(routeShowsRootTabBar("shares/index")).toBe(true);
    expect(routeShowsRootTabBar("file/[id]/archive")).toBe(true);
    expect(routeShowsRootTabBar("file/[id]/read")).toBe(false);
    expect(routeShowsRootTabBar("(tabs)")).toBe(false);
  });
});
