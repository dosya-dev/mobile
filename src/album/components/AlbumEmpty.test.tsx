import { fireEvent, render, screen } from "@testing-library/react-native";
import { AlbumEmpty } from "./TimelineGrid";

describe("AlbumEmpty (wrapper over the shared EmptyState)", () => {
  it("draws the picture, the heading, the line and the next step", () => {
    const onNew = jest.fn();
    render(<AlbumEmpty testID="x" icon="albums-outline" title="No albums yet" description="Gather photos." primary={{ label: "New album", onPress: onNew }} />);
    expect(screen.getByRole("header", { name: "No albums yet" })).toBeTruthy();
    expect(screen.getByTestId("x-body")).toHaveTextContent("Gather photos.");
    expect(screen.getByTestId("empty-state-art", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId("empty-state-badge", { includeHiddenElements: true })).toBeNull();
    fireEvent.press(screen.getByTestId("x-primary"));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("with onRetry is the failed-load variant: red badge and Try again wired to it", () => {
    const retry = jest.fn();
    render(<AlbumEmpty testID="y" icon="alert-circle-outline" title="We couldn't load this" onRetry={retry} />);
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
    fireEvent.press(screen.getByTestId("y-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("an alert icon without a retry still draws the badge", () => {
    render(<AlbumEmpty icon="alert-circle-outline" title="Oops" />);
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
  });
});
