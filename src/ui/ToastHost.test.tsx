import { Alert } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { TOAST_ACTION_MIN_MS, TOAST_MAX_MS, TOAST_MS, ToastHost, toastDuration } from "./ToastHost";
import { toast } from "./toast";
import { useToastStore } from "./toastStore";

const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});

function mountHost() {
  return render(<SafeAreaProvider><ToastHost /></SafeAreaProvider>);
}

beforeEach(() => {
  jest.useFakeTimers();
  alert.mockClear();
  useToastStore.setState({ current: null, hosts: 0, top: null });
});
afterEach(() => jest.useRealTimers());

describe("toast()", () => {
  it("shows a success in the app, without a dialog, and takes it down by itself", () => {
    mountHost();
    act(() => toast("3 items moved"));
    expect(screen.getByTestId("toast")).toHaveTextContent("3 items moved");
    expect(alert).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(TOAST_MS + 500); });
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("goes away on a tap", () => {
    mountHost();
    act(() => toast("Renamed"));
    fireEvent.press(screen.getByTestId("toast"));
    act(() => { jest.advanceTimersByTime(500); });
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("replaces the message on screen with a newer one, which gets its own full time", () => {
    mountHost();
    act(() => toast("Renamed"));
    act(() => { jest.advanceTimersByTime(TOAST_MS - 200); });
    act(() => toast("Moved to trash"));
    act(() => { jest.advanceTimersByTime(600); });
    expect(screen.getByTestId("toast")).toHaveTextContent("Moved to trash");
    act(() => { jest.advanceTimersByTime(TOAST_MS); });
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  // An error has to be read, and must not sit unseen behind a native sheet.
  it("keeps an error as a dialog", () => {
    mountHost();
    act(() => toast("The file could not be moved", "error"));
    expect(alert).toHaveBeenCalledWith(expect.any(String), "The file could not be moved");
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  // "Close and reopen the app" must not slide away unread.
  it("keeps a notice as a dialog", () => {
    mountHost();
    act(() => toast("Close dosya.dev and open it again", "notice"));
    expect(alert).toHaveBeenCalledWith(expect.any(String), "Close dosya.dev and open it again");
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("gives a longer message longer on screen, up to a ceiling", () => {
    expect(toastDuration("Renamed")).toBe(TOAST_MS);
    expect(toastDuration("x".repeat(80))).toBeGreaterThan(TOAST_MS);
    expect(toastDuration("x".repeat(2000))).toBe(TOAST_MAX_MS);
  });

  it("falls back to a dialog when nothing is mounted to draw it", () => {
    toast("Saved");
    expect(alert).toHaveBeenCalledWith(expect.any(String), "Saved");
    expect(useToastStore.getState().current).toBeNull();
  });

  it("stops drawing in the app once the host is gone", () => {
    const view = mountHost();
    view.unmount();
    toast("Saved");
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

// Android 13 and later draw their own "Copied" message. Ours on top of it was
// two pills stacked on each other saying the same thing.
describe('toast(message, "copied")', () => {
  const { Platform } = jest.requireActual("react-native");
  const os = Platform.OS;
  const version = Platform.Version;
  function onDevice(nextOs: string, nextVersion: number | string) {
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => nextOs });
    Object.defineProperty(Platform, "Version", { configurable: true, get: () => nextVersion });
  }
  afterEach(() => onDevice(os, version));

  it("says nothing where Android confirms the copy itself", () => {
    onDevice("android", 35);
    mountHost();
    act(() => toast("Link copied", "copied"));
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });

  it("still confirms on an older Android, which stays silent", () => {
    onDevice("android", 31);
    mountHost();
    act(() => toast("Link copied", "copied"));
    expect(screen.getByTestId("toast")).toHaveTextContent("Link copied");
  });

  it("still confirms on an iPhone", () => {
    onDevice("ios", "18.1");
    mountHost();
    act(() => toast("Link copied", "copied"));
    expect(screen.getByTestId("toast")).toHaveTextContent("Link copied");
  });
});

// The file viewer's sheet holds the bottom of the screen: a message above it
// covered the file's name, so that screen asks for the top.
describe("where the message sits", () => {
  function anchor(): Record<string, unknown> {
    let node: any = screen.getByTestId("toast");
    while (node) {
      const flat = Object.assign({}, ...[node.props.style].flat(3).filter(Boolean));
      if ("marginTop" in flat || "marginBottom" in flat) return flat;
      node = node.parent;
    }
    return {};
  }

  it("is above the tab bar by default", () => {
    mountHost();
    act(() => toast("Renamed"));
    expect(anchor()).toHaveProperty("marginBottom");
    expect(anchor()).not.toHaveProperty("marginTop");
  });

  it("is under the top bar while a screen asks for the top", () => {
    mountHost();
    act(() => useToastStore.setState({ top: 120 }));
    act(() => toast("Starred"));
    expect(anchor()).toEqual(expect.objectContaining({ marginTop: 120 }));
    expect(anchor()).not.toHaveProperty("marginBottom");
  });
});

describe("toast and screen readers", () => {
  const { AccessibilityInfo, Platform } = jest.requireActual("react-native");

  it("stays at least ten seconds, and three times as long, while a screen reader is on", () => {
    expect(toastDuration("Renamed", true)).toBe(10_000);
    expect(toastDuration("x".repeat(2000), true)).toBe(TOAST_MAX_MS * 3);
  });

  it("is queued behind what VoiceOver is saying on iOS", () => {
    const spy = jest.spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions").mockImplementation(() => {});
    mountHost();
    act(() => toast("Renamed"));
    expect(spy).toHaveBeenCalledWith("Renamed", { queue: true });
    spy.mockRestore();
  });

  it("leaves Android to the live region, so TalkBack reads it once", () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => "android" });
    const plain = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    const queued = jest.spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions").mockImplementation(() => {});
    try {
      mountHost();
      act(() => toast("Renamed"));
      expect(plain).not.toHaveBeenCalled();
      expect(queued).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
      plain.mockRestore();
      queued.mockRestore();
    }
  });
});

describe("toast with an action", () => {
  it("draws the button, which runs once and takes the message down", () => {
    const undo = jest.fn();
    mountHost();
    act(() => toast("We won't show this memory again.", "success", { label: "Undo", onPress: undo }));
    expect(screen.getByTestId("toast")).toHaveTextContent(/We won't show this memory again\./);
    fireEvent.press(screen.getByTestId("toast-action"));
    expect(undo).toHaveBeenCalledTimes(1);
    act(() => { jest.advanceTimersByTime(500); });
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("stays up long enough to reach the button", () => {
    mountHost();
    act(() => toast("Saved", "success", { label: "Open", onPress: () => {} }));
    act(() => { jest.advanceTimersByTime(TOAST_MS + 500); });
    expect(screen.getByTestId("toast-action")).toBeTruthy();
    act(() => { jest.advanceTimersByTime(TOAST_ACTION_MIN_MS); });
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("with no host, the dialog carries the button", () => {
    const onPress = jest.fn();
    toast("Saved", "success", { label: "Open", onPress });
    expect(alert).toHaveBeenCalledWith(expect.any(String), "Saved", [expect.objectContaining({ text: "Open", onPress }), expect.objectContaining({ style: "cancel" })]);
  });
});
