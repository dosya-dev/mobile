/**
 * A Space's screen can stay in the Vault's stack while the storage workspace
 * is switched on another tab: for which Spaces it stays, and when the others
 * go back to the Vault's front screen.
 */
jest.mock("@/lib/keychain", () => ({ getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} }));
jest.mock("@/vault/engine", () => ({ createVaultEngine: () => ({}) }));
jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn(), addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })), NetworkStateType: { WIFI: "WIFI" } }));
jest.mock("@/auth/authStore", () => ({ useAuthStore: { getState: () => ({ user: { id: "u1" } }) } }));

const mockScreen = { focused: true };
const mockRouter = { dismissTo: jest.fn() };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  // As on the phone: a screen behind another tab renders, but its focus effect waits.
  useFocusEffect: (cb: () => void | (() => void)) => {
    const { focused } = mockScreen;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").useEffect(() => (focused ? cb() : undefined), [cb, focused]);
  },
}));

import { act, renderHook } from "@testing-library/react-native";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { useVaultSpaceOpen } from "../album/ui";
import { useVault, type KnownSpace } from "../store";
import { useSpaceHere } from "./useSpaceHere";

const space = (id: string, extra: Partial<KnownSpace> = {}): KnownSpace => ({ id, name: id, selfFounded: true, globalWorkspaceId: "gw-1", shared: false, ...extra });
const opened: string[] = [];

beforeEach(() => {
  mockScreen.focused = true;
  mockRouter.dismissTo.mockClear();
  opened.length = 0;
  useVault.getState().__setEngine({ openWorkspace: async (id: string) => { opened.push(id); }, readWorkspaceName: async () => null, renameWorkspace: async () => {} } as never);
  useVault.setState({
    status: "unlocked",
    activeSpaceId: null,
    spaces: [space("mine"), space("team", { globalWorkspaceId: "gw-9", shared: true }), space("old", { globalWorkspaceId: null })],
  });
  useWorkspaceStore.setState({ activeId: "gw-1" });
});

describe("the storage workspace a Space's screen is looked at from", () => {
  it.each([
    ["has its own Space", "mine", "gw-1", true],
    ["does not have a Space of another one", "mine", "gw-2", false],
    ["has a Space shared with this person", "team", "gw-2", true],
    ["has a Space that is in no storage workspace", "old", "gw-2", true],
    ["is not blamed for a Space this phone does not know", "unknown", "gw-2", true],
    ["is not blamed while none is chosen yet", "mine", null, true],
  ])("%s", (_what, id, activeId, here) => {
    useWorkspaceStore.setState({ activeId });
    const { result } = renderHook(() => useSpaceHere(id));
    expect(result.current).toBe(here);
    expect(mockRouter.dismissTo.mock.calls).toEqual(here ? [] : [["/vault"]]);
  });

  it("sends the screen back once it is looked at, not while another tab is", () => {
    const { result, rerender } = renderHook(() => useSpaceHere("mine"));
    mockScreen.focused = false;
    rerender({});
    act(() => useWorkspaceStore.setState({ activeId: "gw-2" }));
    expect(result.current).toBe(false);
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();

    mockScreen.focused = true;
    rerender({});
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/vault");
  });

  it("leaves it where it is when the workspace was switched back before anybody looked", () => {
    const { result, rerender } = renderHook(() => useSpaceHere("mine"));
    mockScreen.focused = false;
    rerender({});
    act(() => useWorkspaceStore.setState({ activeId: "gw-2" }));
    act(() => useWorkspaceStore.setState({ activeId: "gw-1" }));
    mockScreen.focused = true;
    rerender({});
    expect(result.current).toBe(true);
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
  });
});

describe("an album screen", () => {
  it("opens the Space it is for", async () => {
    const { result } = renderHook(() => useVaultSpaceOpen("mine"));
    await act(async () => {});
    expect(result.current).toBe(true);
    expect(opened).toEqual(["mine"]);
  });

  it("does not open one that the storage workspace does not have", async () => {
    useWorkspaceStore.setState({ activeId: "gw-2" });
    const { result } = renderHook(() => useVaultSpaceOpen("mine"));
    await act(async () => {});
    expect(result.current).toBe(false);
    expect(opened).toEqual([]);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/vault");
  });
});
