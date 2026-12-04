import { Pressable } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { SEEK_STEP_S, seekStep, useSeekBarA11y } from "./seekBarA11y";

function Bar(props: { position: number; duration: number; onSeek: (s: number) => void; disabled?: boolean }) {
  const a11y = useSeekBarA11y(props);
  return <Pressable testID="bar" {...a11y} />;
}

const act = (name: string) => fireEvent(screen.getByTestId("bar"), "accessibilityAction", { nativeEvent: { actionName: name } });

describe("seek bar accessibility", () => {
  it("is an adjustable named element whose value reads position of duration", () => {
    render(<Bar position={83} duration={245} onSeek={() => {}} />);
    const bar = screen.getByTestId("bar");
    expect(bar.props.accessibilityRole).toBe("adjustable");
    expect(bar.props.accessibilityLabel).toBe("Playback position");
    expect(bar.props.accessibilityValue).toEqual({ text: "1:23 of 4:05" });
    expect(bar.props.accessibilityActions).toEqual([{ name: "increment" }, { name: "decrement" }]);
  });

  it("seeks ten seconds forward on increment and back on decrement", () => {
    const onSeek = jest.fn();
    render(<Bar position={83} duration={245} onSeek={onSeek} />);
    act("increment");
    expect(onSeek).toHaveBeenLastCalledWith(83 + SEEK_STEP_S);
    act("decrement");
    expect(onSeek).toHaveBeenLastCalledWith(83 - SEEK_STEP_S);
  });

  it("stays inside the track", () => {
    expect(seekStep(240, 245, 1)).toBe(245);
    expect(seekStep(4, 245, -1)).toBe(0);
  });

  it("offers no actions before the length is known, but still reports the position", () => {
    const onSeek = jest.fn();
    render(<Bar position={5} duration={0} onSeek={onSeek} />);
    const bar = screen.getByTestId("bar");
    expect(bar.props.accessibilityActions).toEqual([]);
    expect(bar.props.accessibilityValue).toEqual({ text: "0:05" });
    act("increment");
    expect(onSeek).not.toHaveBeenCalled();
  });
});
