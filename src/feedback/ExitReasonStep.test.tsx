import { render, screen, fireEvent } from "@testing-library/react-native";
import { ExitReasonStep } from "./ExitReasonStep";

it("Skip hands back null, always enabled", () => {
  const onContinue = jest.fn();
  render(<ExitReasonStep onContinue={onContinue} />);
  fireEvent.press(screen.getByText("Skip"));
  expect(onContinue).toHaveBeenCalledTimes(1);
  expect(onContinue).toHaveBeenCalledWith(null);
});

it("Continue needs a reason, and carries the trimmed detail", () => {
  const onContinue = jest.fn();
  render(<ExitReasonStep onContinue={onContinue} />);
  fireEvent.press(screen.getByText("Continue"));
  expect(onContinue).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Too expensive"));
  fireEvent.press(screen.getByText("Continue"));
  expect(onContinue).toHaveBeenLastCalledWith({ reason: "too_expensive" });
  fireEvent.changeText(screen.getByLabelText("Anything else? (optional)"), "  cheaper plan ");
  fireEvent.press(screen.getByText("Continue"));
  expect(onContinue).toHaveBeenLastCalledWith({ reason: "too_expensive", detail: "cheaper plan" });
});

it("both buttons are disabled while busy", () => {
  const onContinue = jest.fn();
  render(<ExitReasonStep onContinue={onContinue} busy />);
  fireEvent.press(screen.getByText("Too expensive"));
  fireEvent.press(screen.getByText("Skip"));
  fireEvent.press(screen.getByTestId("exit-reason-continue"));
  expect(onContinue).not.toHaveBeenCalled();
});
