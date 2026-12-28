import { AppState, Platform } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { BatteryGuidance } from "./BatteryGuidance";

const mockBlocks = jest.fn(async (): Promise<string[]> => []);
const mockOpen = jest.fn(async () => {});
jest.mock("../../../modules/dosya-personas-background", () => ({
  backgroundBlocks: () => mockBlocks(),
  openBatterySettings: () => mockOpen(),
}));
const mockDevice = { manufacturer: "Google" };
jest.mock("expo-device", () => ({ get manufacturer() { return mockDevice.manufacturer; } }));

const os = Platform.OS;
beforeEach(() => {
  Platform.OS = "android";
  mockDevice.manufacturer = "Google";
  mockBlocks.mockResolvedValue(["batteryOptimized"]);
});
afterEach(() => { Platform.OS = os; });

describe("BatteryGuidance", () => {
  it("offers the battery settings while Android limits the app", async () => {
    render(<BatteryGuidance />);
    fireEvent.press(await screen.findByTestId("battery-guidance-open"));
    expect(mockOpen).toHaveBeenCalled();
    expect(screen.queryByTestId("battery-guidance-samsung")).toBeNull();
  });

  it("adds the sleeping-apps guidance on a Samsung, also with the limit off", async () => {
    mockDevice.manufacturer = "samsung";
    mockBlocks.mockResolvedValue([]);
    render(<BatteryGuidance />);
    expect(await screen.findByTestId("battery-guidance-samsung")).toBeTruthy();
  });

  it("goes away when the user comes back having allowed it", async () => {
    // The styling layer listens too, so every listener is told.
    const listeners: ((s: "active") => void)[] = [];
    const spy = jest.spyOn(AppState, "addEventListener").mockImplementation((_e, fn) => { listeners.push(fn as never); return { remove: jest.fn() } as never; });
    render(<BatteryGuidance />);
    await screen.findByTestId("battery-guidance");
    mockBlocks.mockResolvedValue([]);
    await act(async () => { for (const fn of listeners) fn("active"); });
    await waitFor(() => expect(screen.queryByTestId("battery-guidance")).toBeNull());
    spy.mockRestore();
  });

  it("shows nothing on iOS", () => {
    Platform.OS = "ios";
    render(<BatteryGuidance />);
    expect(screen.queryByTestId("battery-guidance")).toBeNull();
  });
});
