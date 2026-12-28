const mockNative = {
  scan: jest.fn(),
  ask: jest.fn(),
  deviceName: jest.fn(() => "iPhone"),
  send: jest.fn(),
  cancel: jest.fn(),
  openPage: jest.fn(async (_key: string) => "sealed-address"),
  askPage: jest.fn(async (..._a: unknown[]) => ({})),
  sendToPage: jest.fn(),
  closePage: jest.fn(),
  look: jest.fn(async (_tiles: number) => ({ count: 2655, tiles: ["data:image/jpeg;base64,/9j/AAAA", ""] })),
  addListener: jest.fn((_event: string, _fn: (p: unknown) => void) => ({ remove: jest.fn() })),
};
jest.mock("../modules/dosya-computer-transfer", () => ({ get computerTransferNative() { return mockNative; } }));
const mockLeave = jest.fn(async (..._a: unknown[]) => {});
jest.mock("@/computer-transfer/room", () => ({ leaveAddress: (...a: unknown[]) => mockLeave(...a) }));
jest.mock("@/lib/deviceId", () => ({ ensureDeviceId: jest.fn(async () => "device-1") }));
const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockStore.delete(k); }),
}));
const mockPermission = jest.fn(async (..._asked: unknown[]) => ({ granted: true, accessPrivileges: "all" }));
jest.mock("expo-media-library", () => ({ requestPermissionsAsync: (...a: unknown[]) => mockPermission(...a) }));
let mockParams: Record<string, string> = {};
const mockRouter = { canGoBack: jest.fn(() => true), back: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => mockParams, useRouter: () => mockRouter }));

import { Platform } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import SendToComputer from "./send-to-computer";

const F = "A".repeat(43);
const PARAMS = { v: "1", h: "192.168.1.5", p: "50123", f: F, t: "one-time-token-123456", n: "MacBook Air" };
const LINK = `dosya://send-to-computer?${Object.entries(PARAMS).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
const figures = { planning: false, files: 10, bytes: 1000, filesDone: 10, bytesDone: 1000, already: 3, failed: 0, seconds: 5 };
const refusal = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockParams = {};
  mockPermission.mockResolvedValue({ granted: true, accessPrivileges: "all" });
  mockNative.ask.mockImplementation(async (_t, path) => (path === "/v1/pair" ? { token: "phones-own-token-1234" } : {}));
  mockNative.send.mockResolvedValue({ ...figures, outcome: "done" });
});

async function paired() {
  mockNative.scan.mockResolvedValue(LINK);
  render(<SendToComputer />);
  fireEvent.press(await screen.findByTestId("scan-code"));
  await screen.findByTestId("send-all");
}

describe("SendToComputer", () => {
  it("pairs with the scanned computer and keeps the phone's own token, not the one in the code", async () => {
    await paired();
    expect(screen.getByText("MacBook Air")).toBeTruthy();
    expect([...mockStore.values()].join()).toContain("phones-own-token-1234");
    expect([...mockStore.values()].join()).not.toContain(PARAMS.t);
  });

  it("sends with the phone's token and shows the result", async () => {
    await paired();
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByTestId("transfer-result")).toBeTruthy();
    expect(mockNative.send).toHaveBeenCalledWith(expect.objectContaining({ token: "phones-own-token-1234", fingerprint: F }), true);
    expect(screen.getByText("10 files sent")).toBeTruthy();
    expect(screen.getByText("3 files were already there")).toBeTruthy();
    expect(screen.queryByTestId("transfer-failed")).toBeNull();
    fireEvent.press(screen.getByTestId("close"));
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it("shows the library before it starts", async () => {
    await paired();
    expect(await screen.findByText("2,655 photos and videos")).toBeTruthy();
    expect(mockNative.look).toHaveBeenCalledTimes(1);
  });

  it("asks for photos and videos, not for music", async () => {
    await paired();
    await waitFor(() => expect(mockPermission).toHaveBeenCalledWith(false, ["photo", "video"]));
  });

  it("says so when there was nothing new", async () => {
    mockNative.send.mockResolvedValue({ ...figures, files: 0, bytes: 0, filesDone: 0, bytesDone: 0, outcome: "done" });
    await paired();
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByText("Everything was already there")).toBeTruthy();
  });

  it("says how many files did not make it", async () => {
    mockNative.send.mockResolvedValue({ ...figures, failed: 2, outcome: "done" });
    await paired();
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByTestId("transfer-failed")).toHaveTextContent(/^2 files could not be sent/);
    expect(screen.queryByText("Everything is on your computer")).toBeNull();
    expect(screen.getByTestId("send-again")).toHaveTextContent("Copy everything");
  });

  it("shows progress while it sends", async () => {
    mockNative.send.mockReturnValue(new Promise(() => {}));
    await paired();
    fireEvent.press(screen.getByTestId("send-all"));
    await screen.findByTestId("stop");
    // Its own name: iOS shares an event between all modules that declare it.
    expect(mockNative.addListener.mock.calls[0][0]).toBe("onTransferProgress");
    const tell = (p: object) => act(() => mockNative.addListener.mock.calls[0][1]({ ...figures, takenAt: Date.UTC(2026, 7, 15), ...p }));
    tell({ planning: true, filesDone: 0, bytesDone: 0, seconds: 0 });
    expect(screen.getByTestId("time-left")).toHaveTextContent("Counting your photos");
    tell({ filesDone: 4, bytesDone: 400, seconds: 4 });
    expect(screen.getByTestId("transfer-count")).toHaveTextContent("4 of 10 files");
    expect(screen.getByTestId("time-left")).toHaveTextContent("6s left");
    expect(screen.getByText("Copying August 2026")).toBeTruthy();
    fireEvent.press(screen.getByTestId("stop"));
    expect(mockNative.cancel).toHaveBeenCalled();
  });

  it("asks before it pairs with a code opened as a link, then pairs once", async () => {
    mockParams = PARAMS;
    const view = render(<SendToComputer />);
    const question = await screen.findByTestId("confirm-computer");
    expect(question).toHaveTextContent(/Connect to MacBook Air\?/);
    expect(question).toHaveTextContent(/192\.168\.1\.5/);
    expect(mockNative.ask).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("connect"));
    await screen.findByTestId("send-all");
    view.rerender(<SendToComputer />);
    expect(mockNative.ask).toHaveBeenCalledTimes(1);
  });

  it("keeps the computer it knows when the person says no to a link", async () => {
    await paired();
    const kept = [...mockStore.values()].join();
    screen.unmount();
    mockNative.ask.mockClear();
    mockParams = { ...PARAMS, h: "192.168.1.66", t: "someone-elses-token-1", n: "Other PC" };
    render(<SendToComputer />);
    fireEvent.press(await screen.findByTestId("do-not-connect"));
    await screen.findByTestId("send-all");
    expect(screen.getByText("MacBook Air")).toBeTruthy();
    expect(screen.queryByText("Other PC")).toBeNull();
    expect(mockNative.ask).not.toHaveBeenCalled();
    expect([...mockStore.values()].join()).toBe(kept);
  });

  it.each([["unreachable", /same Wi-Fi/], ["code_used", /already used/], ["scanner_missing", /camera app/]])("explains %s", async (code, words) => {
    mockNative.ask.mockRejectedValue(refusal(code));
    mockNative.scan.mockResolvedValue(LINK);
    render(<SendToComputer />);
    fireEvent.press(await screen.findByTestId("scan-code"));
    expect(await screen.findByTestId("transfer-problem")).toHaveTextContent(words);
  });

  it("sends people to Settings for the local network only where that switch exists", async () => {
    mockNative.scan.mockResolvedValue(LINK);
    mockNative.ask.mockRejectedValue(refusal("unreachable"));
    render(<SendToComputer />);
    fireEvent.press(await screen.findByTestId("scan-code"));
    const problem = await screen.findByTestId("transfer-problem");
    if (Platform.OS === "android") {
      expect(problem).not.toHaveTextContent(/Settings/);
      expect(screen.queryByText("Open settings")).toBeNull();
    } else {
      expect(problem).toHaveTextContent(/Settings/);
    }
  });

  it("forgets a computer that no longer knows this phone", async () => {
    await paired();
    mockNative.ask.mockRejectedValue(refusal("not_paired"));
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByTestId("scan-code")).toBeTruthy();
    await waitFor(() => expect(mockStore.size).toBe(0));
  });

  it("does not start without access to the photos, and says when it is partial", async () => {
    mockPermission.mockResolvedValue({ granted: false, accessPrivileges: "none" });
    await paired();
    expect(screen.queryByTestId("transfer-problem")).toBeNull();
    expect(mockNative.look).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByTestId("transfer-problem")).toHaveTextContent(/see your photos/);
    expect(mockNative.send).not.toHaveBeenCalled();
    mockPermission.mockResolvedValue({ granted: true, accessPrivileges: "limited" });
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByTestId("limited-access")).toBeTruthy();
  });

  it("keeps the computer when the connection drops, so sending again continues", async () => {
    mockNative.send.mockResolvedValue({ ...figures, outcome: "disconnected" });
    await paired();
    fireEvent.press(screen.getByTestId("send-all"));
    expect(await screen.findByTestId("transfer-problem")).toHaveTextContent(/continue where it stopped/);
    expect(screen.getByTestId("send-all")).toBeTruthy();
  });
});

describe("SendToComputer to a page in a browser", () => {
  const PAGE = `dosya://send-to-computer?v=2&r=K7MPX4QR2B&k=${F}&n=Chrome`;
  async function met() {
    mockNative.scan.mockResolvedValue(PAGE);
    render(<SendToComputer />);
    fireEvent.press(await screen.findByTestId("scan-code"));
    await screen.findByTestId("send-all");
  }

  it("meets the page in its room and sends to it, and remembers nothing", async () => {
    mockNative.sendToPage.mockResolvedValue({ ...figures, outcome: "done" });
    await met();
    expect(mockNative.openPage).toHaveBeenCalledWith(F);
    expect(mockLeave).toHaveBeenCalledWith("K7MPX4QR2B", "sealed-address");
    expect(mockStore.size).toBe(0);
    fireEvent.press(screen.getByTestId("send-all"));
    await screen.findByTestId("transfer-result");
    expect(mockNative.send).not.toHaveBeenCalled();
  });

  it("asks for the new code when the page is lost", async () => {
    mockNative.sendToPage.mockResolvedValue({ ...figures, outcome: "disconnected" });
    await met();
    fireEvent.press(screen.getByTestId("send-all"));
    await screen.findByTestId("transfer-problem");
    expect(screen.getByTestId("scan-code")).toBeTruthy();
  });

  it("says what to look for when the page does not come", async () => {
    mockNative.askPage.mockRejectedValueOnce(refusal("unreachable"));
    mockNative.scan.mockResolvedValue(PAGE);
    render(<SendToComputer />);
    fireEvent.press(await screen.findByTestId("scan-code"));
    expect(await screen.findByText(/Allow/)).toBeTruthy();
  });

  it("asks first when the phone's camera opened it, and stops listening when it is left", async () => {
    mockParams = { v: "2", r: "K7MPX4QR2B", k: F, n: "Chrome" };
    const { unmount } = render(<SendToComputer />);
    // A link can come from anywhere: nothing is opened or sent before a yes.
    const connect = await screen.findByTestId("connect");
    expect(mockNative.openPage).not.toHaveBeenCalled();
    fireEvent.press(connect);
    await screen.findByTestId("send-all");
    unmount();
    expect(mockNative.closePage).toHaveBeenCalled();
  });
});
