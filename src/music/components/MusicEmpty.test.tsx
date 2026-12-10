import { fireEvent, render, screen } from "@testing-library/react-native";
import { MusicEmpty } from "./MusicEmpty";

describe("MusicEmpty (wrapper over the shared EmptyState)", () => {
  it("draws the heading, the line and the next step, without a badge", () => {
    const onNew = jest.fn();
    render(<MusicEmpty testID="m" title="No playlists yet" description="Make a playlist." primary={{ label: "New playlist", onPress: onNew }} />);
    expect(screen.getByRole("header", { name: "No playlists yet" })).toBeTruthy();
    expect(screen.getByTestId("m-body")).toHaveTextContent("Make a playlist.");
    expect(screen.queryByTestId("empty-state-badge", { includeHiddenElements: true })).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "New playlist" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("with onRetry is the failed-load variant with Try again", () => {
    const retry = jest.fn();
    render(<MusicEmpty testID="e" icon="alert-circle-outline" title="We couldn't load your songs" onRetry={retry} />);
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
    fireEvent.press(screen.getByTestId("e-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
