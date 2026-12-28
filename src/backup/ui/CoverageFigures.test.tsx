import { render, screen, fireEvent } from "@testing-library/react-native";
import { CoverageFigures } from "./CoverageFigures";

describe("CoverageFigures", () => {
  it("shows backed-up, pending, and failed counts", () => {
    render(<CoverageFigures uploaded={1204} pending={37} failed={0} skipped={0} />);
    expect(screen.getByTestId("count-uploaded")).toHaveTextContent("1204");
    expect(screen.getByTestId("count-pending")).toHaveTextContent("37");
    expect(screen.getByTestId("count-error")).toHaveTextContent("0");
    expect(screen.queryByTestId("count-skipped")).toBeNull();
  });

  it("surfaces items skipped by the size limit apart from the pending count", () => {
    // Skipped items never retry, so folding them into pending would report
    // the backup as unfinished forever.
    render(<CoverageFigures uploaded={5} pending={0} failed={0} skipped={4} />);
    expect(screen.getByTestId("count-skipped")).toHaveTextContent("4 too large");
    expect(screen.getByTestId("count-pending")).toHaveTextContent("0");
  });

  it("shows a waiting figure only once something is held", () => {
    // A held row is still a pending row, so the waiting figure is a breakdown
    // of pending, not a fourth bucket; with nothing held it stays out of the way.
    render(<CoverageFigures uploaded={5} pending={30} waiting={12} failed={0} skipped={0} />);
    expect(screen.getByTestId("count-pending")).toHaveTextContent("30");
    expect(screen.getByTestId("count-waiting")).toHaveTextContent("12");
    expect(screen.getByText("Waiting")).toBeTruthy();
  });

  it("names the uploads the system already holds under pending, and only when there are some", () => {
    const { unmount } = render(<CoverageFigures uploaded={5} pending={30} queued={12} failed={0} skipped={0} />);
    expect(screen.getByTestId("count-pending")).toHaveTextContent("30");
    expect(screen.getByTestId("count-queued")).toHaveTextContent("12 queued");
    unmount();
    render(<CoverageFigures uploaded={5} pending={30} failed={0} skipped={0} />);
    expect(screen.queryByTestId("count-queued")).toBeNull();
  });

  it("leaves the waiting figure out when nothing is held, or when not given", () => {
    const { unmount } = render(<CoverageFigures uploaded={5} pending={30} waiting={0} failed={0} skipped={0} />);
    expect(screen.queryByTestId("count-waiting")).toBeNull();
    unmount();
    render(<CoverageFigures uploaded={5} pending={30} failed={0} skipped={0} />);
    expect(screen.queryByTestId("count-waiting")).toBeNull();
  });

  it("makes the failed figure a way in when there are failures", () => {
    const onPress = jest.fn();
    render(<CoverageFigures uploaded={5} pending={0} failed={3} skipped={0} onPressFailed={onPress} />);
    fireEvent.press(screen.getByTestId("failed-tile"));
    expect(onPress).toHaveBeenCalled();
  });

  it("is pressable for size-capped items even with no failures", () => {
    const onPress = jest.fn();
    render(<CoverageFigures uploaded={5} pending={0} failed={0} skipped={2} onPressFailed={onPress} />);
    fireEvent.press(screen.getByTestId("failed-tile"));
    expect(onPress).toHaveBeenCalled();
  });

  it("is not pressable when nothing has failed or been skipped", () => {
    const onPress = jest.fn();
    render(<CoverageFigures uploaded={5} pending={0} failed={0} skipped={0} onPressFailed={onPress} />);
    fireEvent.press(screen.getByTestId("failed-tile"));
    expect(onPress).not.toHaveBeenCalled();
  });
});
