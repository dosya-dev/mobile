import { AccessibilityInfo, Platform } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { ErrorBanner, ErrorText } from "./ErrorText";

describe("announced error lines", () => {
  const announce = AccessibilityInfo.announceForAccessibility as jest.Mock;
  beforeEach(() => announce.mockClear());

  it("marks the banner's text as an assertive alert and announces it on iOS", () => {
    render(<ErrorBanner message="Wrong password" testID="err" />);
    const err = screen.getByTestId("err");
    expect(err.props.accessibilityRole).toBe("alert");
    expect(err.props.accessibilityLiveRegion).toBe("assertive");
    expect(announce).toHaveBeenCalledWith("Wrong password");
  });

  it("draws and says nothing without a message", () => {
    render(<ErrorBanner message={null} testID="err" />);
    expect(screen.queryByTestId("err")).toBeNull();
    expect(announce).not.toHaveBeenCalled();
  });

  it("announces again when the message changes, not on every render", () => {
    const { rerender } = render(<ErrorText testID="e">First</ErrorText>);
    rerender(<ErrorText testID="e">First</ErrorText>);
    expect(announce).toHaveBeenCalledTimes(1);
    rerender(<ErrorText testID="e">Second</ErrorText>);
    expect(announce).toHaveBeenLastCalledWith("Second");
  });

  it("leaves Android to the live region (no second announcement)", () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => "android" });
    try {
      render(<ErrorText testID="e">Offline</ErrorText>);
      expect(screen.getByTestId("e").props.accessibilityLiveRegion).toBe("assertive");
      expect(announce).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
    }
  });
});
