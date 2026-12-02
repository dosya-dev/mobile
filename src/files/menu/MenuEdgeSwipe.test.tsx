import { act, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { State } from "react-native-gesture-handler";
import { fireGestureHandler, getByGestureTestId } from "react-native-gesture-handler/jest-utils";
import { useSharedValue } from "react-native-reanimated";
import { BackHandler, Platform } from "react-native";
import { EDGE_BACK_WINDOW_MS, MenuEdgeSwipe, __setEdgeTouchForTest, backOpensMenu } from "./MenuEdgeSwipe";
import { FilesMenuProgressContext } from "./menuMotion";
import { useFilesMenu } from "./menuStore";
import { useFilesInteraction } from "./interactionStore";

jest.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));

function Harness() {
  const progress = useSharedValue(0);
  return (
    <FilesMenuProgressContext.Provider value={progress}>
      <MenuEdgeSwipe><Text>files</Text></MenuEdgeSwipe>
    </FilesMenuProgressContext.Provider>
  );
}

const swipe = (dx: number, vx = 0) =>
  act(() => {
    fireGestureHandler(getByGestureTestId("files-menu-edge"), [
      { state: State.BEGAN, translationX: 0, velocityX: 0 },
      { state: State.ACTIVE, translationX: dx / 2, velocityX: vx },
      { translationX: dx, velocityX: vx },
      { state: State.END, translationX: dx, velocityX: vx },
    ]);
  });

beforeEach(() => {
  __setEdgeTouchForTest(0);
  useFilesMenu.setState({ open: false, dragging: false });
  useFilesInteraction.setState({ busy: false });
});

describe("MenuEdgeSwipe", () => {
  it("renders the screen it wraps", () => {
    render(<Harness />);
    expect(screen.getByText("files")).toBeTruthy();
  });

  it("a long swipe from the edge opens the menu", () => {
    render(<Harness />);
    swipe(200);
    expect(useFilesMenu.getState()).toMatchObject({ open: true, dragging: false });
  });

  it("a short slow swipe lets it fall closed", () => {
    render(<Harness />);
    swipe(40);
    expect(useFilesMenu.getState()).toMatchObject({ open: false, dragging: false });
  });

  it("a quick flick opens it", () => {
    render(<Harness />);
    swipe(30, 800);
    expect(useFilesMenu.getState().open).toBe(true);
  });

  it("is off while the browser is selecting or dragging", () => {
    useFilesInteraction.setState({ busy: true });
    render(<Harness />);
    const gesture = getByGestureTestId("files-menu-edge") as unknown as { config: { enabled?: boolean } };
    expect(gesture.config.enabled).toBe(false);
  });

  it("a pan that began and failed (a scroll flick from the strip) never opens it", () => {
    render(<Harness />);
    act(() => {
      fireGestureHandler(getByGestureTestId("files-menu-edge"), [
        { state: State.BEGAN, translationX: 0, velocityX: 0 },
        { state: State.FAILED, translationX: 30, velocityX: 800 },
      ]);
    });
    expect(useFilesMenu.getState()).toMatchObject({ open: false, dragging: false });
  });
});

// With gesture navigation the system takes an edge swipe as "back", and back
// on the Files root leaves the app: pulling the menu out closed the app.
describe("back after a touch in the edge strip", () => {
  it("opens the menu instead of leaving, once", () => {
    __setEdgeTouchForTest(1000);
    expect(backOpensMenu(1000 + 300)).toBe(true);
    expect(useFilesMenu.getState().open).toBe(true);
    useFilesMenu.setState({ open: false });
    // The touch is spent: the next back is an ordinary one.
    expect(backOpensMenu(1000 + 400)).toBe(false);
    expect(useFilesMenu.getState().open).toBe(false);
  });

  it("leaves an ordinary back alone: no edge touch, or one too long ago", () => {
    expect(backOpensMenu(5000)).toBe(false);
    __setEdgeTouchForTest(1000);
    expect(backOpensMenu(1000 + EDGE_BACK_WINDOW_MS + 1)).toBe(false);
    expect(useFilesMenu.getState().open).toBe(false);
  });

  describe("on Android", () => {
    const os = Platform.OS;
    let back: (() => boolean | null | undefined) | undefined;
    beforeEach(() => {
      Platform.OS = "android";
      back = undefined;
      jest.spyOn(BackHandler, "addEventListener").mockImplementation(((_e: string, fn: () => boolean) => { back = fn; return { remove: () => { back = undefined; } }; }) as never);
    });
    afterEach(() => { Platform.OS = os; jest.restoreAllMocks(); });

    // The gesture test utilities always carry a pan through to active, so the
    // touch the system takes away is set through the seam; the real sequence
    // was checked on a phone with gesture navigation.
    it("a finger down in the strip, then back, opens the menu and spends the back", () => {
      render(<Harness />);
      __setEdgeTouchForTest(Date.now());
      let handled: boolean | null | undefined;
      act(() => { handled = back?.(); });
      expect(handled).toBe(true);
      expect(useFilesMenu.getState().open).toBe(true);
    });

    it("a swipe the pan completed itself leaves nothing behind for a later back", () => {
      render(<Harness />);
      swipe(200);
      act(() => { useFilesMenu.setState({ open: false }); });
      expect(back?.()).toBe(false);
    });

    it("does not listen while the menu is open or the browser is busy", () => {
      useFilesMenu.setState({ open: true });
      render(<Harness />);
      expect(back).toBeUndefined();
    });
  });
});
