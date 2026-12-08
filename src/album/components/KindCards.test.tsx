import { fireEvent, render, screen } from "@testing-library/react-native";
import { KindCards } from "./KindCards";

describe("KindCards", () => {
  it.each(["cards", "rows"] as const)("%s: four radios in a radiogroup, only the value checked", (variant) => {
    const onChange = jest.fn();
    render(<KindCards value="trip" onChange={onChange} variant={variant} />);
    expect(screen.getByLabelText("Album kind").props.accessibilityRole).toBe("radiogroup");
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(4);
    expect(radios.map((r) => r.props.accessibilityState.checked)).toEqual([false, true, false, false]);
    expect(screen.getByText("Every photo in a grid by date.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("kind-story"));
    expect(onChange).toHaveBeenCalledWith("story");
  });
});
