import { Dimensions, StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { EmptyState, ErrorState, InlineEmptyState, emptyArtHeight } from "./EmptyState";

const panelHeight = () => StyleSheet.flatten(screen.getByTestId("empty-state-art", { includeHiddenElements: true }).props.style).height;

afterEach(() => jest.restoreAllMocks());

describe("EmptyState", () => {
  it("draws the picture, a header and the line, with the buttons wired", () => {
    const primary = jest.fn();
    const secondary = jest.fn();
    render(
      <EmptyState
        testID="x"
        icon="folder-open-outline"
        title="This folder is empty"
        body="Add files from your phone."
        primary={{ label: "Add files", onPress: primary }}
        secondary={{ label: "New folder", onPress: secondary }}
      />,
    );
    expect(screen.getByRole("header", { name: "This folder is empty" })).toBeTruthy();
    expect(screen.getByTestId("x-body")).toHaveTextContent("Add files from your phone.");
    fireEvent.press(screen.getByRole("button", { name: "Add files" }));
    fireEvent.press(screen.getByTestId("x-secondary"));
    expect(primary).toHaveBeenCalledTimes(1);
    expect(secondary).toHaveBeenCalledTimes(1);
  });

  it("hides the picture from screen readers and draws no badge when not an error", () => {
    render(<EmptyState icon="star-outline" title="Keep what matters close" />);
    const art = screen.getByTestId("empty-state-art", { includeHiddenElements: true });
    expect(art.props.accessibilityElementsHidden).toBe(true);
    expect(art.props.importantForAccessibility).toBe("no-hide-descendants");
    expect(screen.queryByTestId("empty-state-badge", { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("draws the red badge only for an error", () => {
    render(<EmptyState icon="star-outline" title="Oops" error />);
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
  });

  it("shrinks the picture on a short screen and in the compact shape", () => {
    expect(emptyArtHeight(844)).toBe(260);
    expect(emptyArtHeight(667)).toBe(190);
    expect(emptyArtHeight(844, true)).toBe(170);
    expect(emptyArtHeight(667, true)).toBe(130);
    const real = Dimensions.get;
    jest.spyOn(Dimensions, "get").mockImplementation((dim) => (dim === "window" ? { width: 375, height: 667, scale: 2, fontScale: 1 } : real(dim)));
    render(<EmptyState icon="star-outline" title="Short" />);
    expect(panelHeight()).toBe(190);
  });

  it("takes an explicit panel height and extra content", () => {
    render(
      <EmptyState icon="desktop" title="Only this device is signed in" artHeight={150}>
        <EmptyState icon="desktop" title="child" testID="child" artHeight={120} />
      </EmptyState>,
    );
    expect(StyleSheet.flatten(screen.getAllByTestId("empty-state-art", { includeHiddenElements: true })[0].props.style).height).toBe(150);
    expect(screen.getByTestId("child")).toBeTruthy();
  });
});

describe("ErrorState", () => {
  it("uses the common copy, the badge and Try again", () => {
    const retry = jest.fn();
    render(<ErrorState onRetry={retry} />);
    expect(screen.getByRole("header", { name: "We couldn't load this" })).toBeTruthy();
    expect(screen.getByText("Nothing is lost. Check your connection and try again.")).toBeTruthy();
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("error-state-retry")).toBeTruthy();
  });

  it("takes its own title and body", () => {
    render(<ErrorState testID="e" title="We couldn't load your links" body="They still work." onRetry={() => {}} />);
    expect(screen.getByTestId("e-title")).toHaveTextContent("We couldn't load your links");
    expect(screen.getByTestId("e-body")).toHaveTextContent("They still work.");
    expect(screen.getByTestId("e-retry")).toBeTruthy();
  });
});

describe("InlineEmptyState", () => {
  it("draws the mini picture (hidden from screen readers), the text and the action", () => {
    const onPress = jest.fn();
    render(<InlineEmptyState testID="m" icon="sparkles" title="Memories are off" body="Turn them on." action={{ label: "Turn on", onPress }} />);
    const art = screen.getByTestId("empty-state-mini-art", { includeHiddenElements: true });
    expect(art.props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByRole("header", { name: "Memories are off" })).toBeTruthy();
    fireEvent.press(screen.getByTestId("m-action"));
    expect(onPress).toHaveBeenCalled();
    expect(screen.queryByTestId("empty-state-badge", { includeHiddenElements: true })).toBeNull();
  });

  it("badges an error", () => {
    render(<InlineEmptyState icon="sparkles" title="Couldn't load memories" error />);
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
  });
});
