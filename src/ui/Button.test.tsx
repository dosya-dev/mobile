import { render, screen, fireEvent } from "@testing-library/react-native";
import { Button } from "./Button";

describe("Button", () => {
  it("calls onPress when tapped", () => {
    const onPress = jest.fn();
    render(<Button title="Sign in" onPress={onPress} />);
    fireEvent.press(screen.getByText("Sign in"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
  // Regression guard: a centred Button shrinks to its label, so without
  // horizontal padding the text touches both edges. Structural, because the
  // clipping itself is only visible on a device.
  it("keeps horizontal padding so a shrink-to-fit button cannot clip its label", () => {
    render(<Button title="Try again" onPress={() => {}} testID="btn" />);
    expect(screen.getByTestId("btn").props.className).toMatch(/\bpx-\d/);
  });
  // A title can quote a folder, and a folder's name can have 255 characters.
  it("cuts its title to the lines it is given, and still speaks all of it", () => {
    const title = `Save to ${"n".repeat(255)}`;
    render(<Button title={title} numberOfLines={1} onPress={() => {}} testID="btn" />);
    expect(screen.getByText(title).props.numberOfLines).toBe(1);
    expect(screen.getByTestId("btn").props.accessibilityLabel).toBe(title);
  });
  it("does not call onPress while loading", () => {
    const onPress = jest.fn();
    render(<Button title="Sign in" onPress={onPress} loading testID="btn" />);
    fireEvent.press(screen.getByTestId("btn"));
    expect(onPress).not.toHaveBeenCalled();
  });
});

it("brand variant: the green call to action", () => {
  render(<Button title="Continue" onPress={() => {}} variant="brand" testID="btn" />);
  expect(screen.getByTestId("btn").props.className).toMatch(/\bbg-brand\b/);
  expect(screen.getByText("Continue").props.className).toMatch(/\btext-brand-foreground\b/);
});

describe("Button accessibility", () => {
  it("keeps the title as its name while loading and reports busy + disabled", () => {
    render(<Button title="Sign in" onPress={() => {}} loading testID="btn" />);
    const btn = screen.getByTestId("btn");
    expect(btn.props.accessibilityLabel).toBe("Sign in");
    expect(btn.props.accessibilityState).toEqual(expect.objectContaining({ busy: true, disabled: true }));
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("is not busy when idle, and forwards a caller's label and hint", () => {
    render(<Button title="Delete" accessibilityLabel="Delete report.pdf" accessibilityHint="Destructive action" onPress={() => {}} testID="btn" />);
    const btn = screen.getByTestId("btn");
    expect(btn.props.accessibilityLabel).toBe("Delete report.pdf");
    expect(btn.props.accessibilityHint).toBe("Destructive action");
    expect(btn.props.accessibilityState).toEqual(expect.objectContaining({ busy: false, disabled: false }));
  });
});
