import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import { State } from "react-native-gesture-handler";
import { fireGestureHandler, getByGestureTestId } from "react-native-gesture-handler/jest-utils";
import { ZoomableStage } from "./ZoomableStage";

const base = { resetKey: "f1", accessibilityLabel: "Hide controls", testID: "stage" };

describe("ZoomableStage", () => {
  it("is the plain tap target for pages that do not zoom", () => {
    const onTap = jest.fn();
    render(
      <ZoomableStage {...base} zoomable={false} onTap={onTap}>
        <Text>pdf</Text>
      </ZoomableStage>,
    );
    fireEvent.press(screen.getByTestId("stage"));
    expect(onTap).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("viewer-zoom-content")).toBeNull();
  });

  it("wraps a photo in a zoom layer and still toggles the chrome on a single tap", async () => {
    const onTap = jest.fn();
    render(
      <ZoomableStage {...base} zoomable onTap={onTap}>
        <Text>photo</Text>
      </ZoomableStage>,
    );
    expect(screen.getByTestId("viewer-zoom-content")).toBeTruthy();
    expect(screen.getByText("photo")).toBeTruthy();
    fireGestureHandler(getByGestureTestId("viewer-zoom-tap"), [{ state: State.BEGAN }, { state: State.ACTIVE }, { state: State.END }]);
    // The tap reaches JS through scheduleOnRN, which is asynchronous.
    await waitFor(() => expect(onTap).toHaveBeenCalledTimes(1));
  });

  it("names a photo for screen readers, with the chrome toggle as its hint and activation", () => {
    const onTap = jest.fn();
    render(
      <ZoomableStage {...base} name="IMG_1.HEIC" zoomable onTap={onTap}>
        <Text>photo</Text>
      </ZoomableStage>,
    );
    const stage = screen.getByTestId("stage");
    expect(stage.props.accessibilityRole).toBe("image");
    expect(stage.props.accessibilityLabel).toBe("IMG_1.HEIC");
    expect(stage.props.accessibilityHint).toBe("Hide controls");
    stage.props.onAccessibilityTap();
    fireEvent(stage, "accessibilityAction", { nativeEvent: { actionName: "activate" } });
    stage.props.onMagicTap();
    expect(onTap).toHaveBeenCalledTimes(3);
  });

  // The bug: the non-photo page was one "Hide controls" button that swallowed
  // the text, PDF, password field and player controls it holds.
  it("leaves a page that does not zoom transparent, so its content stays reachable", () => {
    const onTap = jest.fn();
    render(
      <ZoomableStage {...base} name="notes.txt" zoomable={false} onTap={onTap}>
        <Text accessibilityRole="button" accessibilityLabel="Unlock">pdf</Text>
      </ZoomableStage>,
    );
    const stage = screen.getByTestId("stage");
    expect(stage.props.accessible).toBe(false);
    expect(stage.props.accessibilityLabel).toBeUndefined();
    expect(stage.props.accessibilityRole).toBeUndefined();
    expect(screen.getByRole("button", { name: "Unlock" })).toBeTruthy();
    stage.props.onMagicTap();
    expect(onTap).toHaveBeenCalledTimes(1);
  });
});
