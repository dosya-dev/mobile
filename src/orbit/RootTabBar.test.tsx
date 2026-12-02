import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { RootTabBar } from "./RootTabBar";
import { useTabBarState } from "./tabBarState";

let mockSegments: string[] = ["trash"];
const mockDismissAll = jest.fn();
const mockNavigate = jest.fn();
let mockCanDismiss = true;
jest.mock("expo-router", () => ({
  useSegments: () => mockSegments,
  useRouter: () => ({ dismissAll: mockDismissAll, navigate: mockNavigate, canDismiss: () => mockCanDismiss }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("./OrbitButton", () => ({ OrbitButton: () => null, ORBIT_SIZE: 56 }));
jest.mock("./OrbitSheet", () => ({ OrbitSheet: () => null }));
jest.mock("@/backup/ui/BackupTabIcon", () => ({ BackupTabIcon: () => null }));
jest.mock("@/vault/ui/VaultTabIcon", () => ({ VaultTabIcon: () => null }));

beforeEach(() => {
  mockSegments = ["trash"];
  mockCanDismiss = true;
  mockDismissAll.mockClear();
  mockNavigate.mockClear();
  useTabBarState.setState({ activeTab: "(files)", barHeight: 66 });
});

it("draws the four tabs over a screen pushed outside the tabs, with the tab it came from selected", () => {
  render(<RootTabBar />);
  expect(screen.getByTestId("root-tab-bar")).toBeTruthy();
  expect(screen.getByTestId("orbit-tab-(files)").props.accessibilityState).toEqual({ selected: true });
  expect(screen.getByTestId("orbit-tab-vault").props.accessibilityState).toEqual({});
  expect(screen.getByTestId("orbit-tab-backup")).toBeTruthy();
  expect(screen.getByTestId("orbit-tab-settings")).toBeTruthy();
});

it("another tab pops what was pushed and switches to it", () => {
  render(<RootTabBar />);
  fireEvent.press(screen.getByTestId("orbit-tab-vault"));
  expect(mockDismissAll).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith("/(tabs)/vault");
});

it("the tab already in front only pops back to it", () => {
  useTabBarState.setState({ activeTab: "settings" });
  render(<RootTabBar />);
  fireEvent.press(screen.getByTestId("orbit-tab-settings"));
  expect(mockDismissAll).toHaveBeenCalledTimes(1);
  expect(mockNavigate).not.toHaveBeenCalled();
});

it("is not drawn on the tabs themselves or on a full-bleed screen", () => {
  mockSegments = ["(tabs)", "(files)"];
  const tabs = render(<RootTabBar />);
  expect(screen.queryByTestId("root-tab-bar")).toBeNull();
  tabs.unmount();
  mockSegments = ["player"];
  render(<RootTabBar />);
  expect(screen.queryByTestId("root-tab-bar")).toBeNull();
});

it("holds through the pop back to the tabs, then goes", () => {
  jest.useFakeTimers();
  const view = render(<RootTabBar />);
  mockSegments = ["(tabs)", "(files)"];
  view.rerender(<RootTabBar />);
  expect(screen.getByTestId("root-tab-bar")).toBeTruthy();
  act(() => { jest.advanceTimersByTime(400); });
  expect(screen.queryByTestId("root-tab-bar")).toBeNull();
  jest.useRealTimers();
});
