jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
const mockNet = { type: "CELLULAR" };
jest.mock("expo-network", () => ({
  getNetworkStateAsync: jest.fn(async () => ({ type: mockNet.type, isConnected: true })),
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
  NetworkStateType: { WIFI: "WIFI", CELLULAR: "CELLULAR", ETHERNET: "ETHERNET" },
}));
jest.mock("@/lib/keychain", () => ({ getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} }));
jest.mock("@/vault/engine", () => ({ createVaultEngine: () => ({}) }));
jest.mock("@/auth/authStore", () => ({ useAuthStore: { getState: () => ({ user: { id: "u1" } }) } }));
const mockWorkspaces = { data: [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 1 }] };
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => mockWorkspaces }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "ws-1" }),
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));

import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { openMemorySpace, photo, renderWithClient } from "@/test-support/vaultAlbumScreen";
import { tinyCitiesBin } from "@/test-support/vaultAlbumFixtures";
import { __resetPlaceIndex } from "@/vault/album/places";
import { useVault } from "@/vault/store";
import PhotosScreen from "./photos";

const realFetch = global.fetch;
beforeEach(() => {
  mockPush.mockClear();
  mockNet.type = "CELLULAR";
  mockWorkspaces.data = [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 1 }];
  __resetPlaceIndex();
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => '"x"' }, arrayBuffer: async () => tinyCitiesBin().slice().buffer })) as never;
});
afterAll(() => { global.fetch = realFetch; });

describe("Vault Photos screen", () => {
  it("groups by month, newest first, and shows a placeholder for a photo with no thumbnail", async () => {
    const { mem, ctx } = openMemorySpace();
    const store = ctx().store;
    const thumb = await store.putThumb("aug", "0123456789abcdef", new Uint8Array([1]), "webp");
    await store.addIndexEntries([photo(mem, "jul", "2026-07-12T10:00:00Z"), photo(mem, "aug", "2026-08-02T10:00:00Z", { thumb })]);
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByText("August 2026")).toBeTruthy());
    const headers = screen.getAllByRole("header").map((h) => h.props.children);
    expect(headers.indexOf("August 2026")).toBeLessThan(headers.indexOf("July 2026"));
    expect(screen.getByTestId("vault-thumb-placeholder-jul")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("vault-thumb-image-aug")).toBeTruthy());
  });

  it("says the Space has no photos yet", async () => {
    openMemorySpace();
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-photos-empty")).toBeTruthy());
    expect(screen.getByText("No photos in this Space yet")).toBeTruthy();
  });

  it("a failed index read shows the error state, not \"no photos\", and Try again re-reads", async () => {
    const { mem, ctx } = openMemorySpace();
    const store = ctx().store;
    await store.addIndexEntries([photo(mem, "jul", "2026-07-12T10:00:00Z")]);
    const read = jest.spyOn(store, "readIndex").mockRejectedValueOnce(new Error("offline"));
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-photos-error")).toBeTruthy());
    expect(screen.queryByTestId("vault-photos-empty")).toBeNull();
    expect(screen.getByText("We couldn't load the photos")).toBeTruthy();
    fireEvent.press(screen.getByTestId("vault-photos-error-retry"));
    await waitFor(() => expect(screen.getByText("July 2026")).toBeTruthy());
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("a trip filters the grid, and All photos brings everything back", async () => {
    const { mem, ctx } = openMemorySpace();
    await ctx().store.addIndexEntries([
      photo(mem, "lis1", "2026-07-12T10:00:00Z", { lat: 38.72, lng: -9.14 }),
      photo(mem, "lis2", "2026-07-13T10:00:00Z", { lat: 38.71, lng: -9.13 }),
      photo(mem, "home", "2026-09-01T10:00:00Z"),
    ]);
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByLabelText("Photos from Lisbon")).toBeTruthy());
    expect(screen.getByTestId("vault-thumb-home")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Photos from Lisbon"));
    await waitFor(() => expect(screen.queryByTestId("vault-thumb-home")).toBeNull());
    expect(screen.getByTestId("vault-thumb-lis1")).toBeTruthy();
    fireEvent.press(screen.getByTestId("vault-all-photos"));
    await waitFor(() => expect(screen.getByTestId("vault-thumb-home")).toBeTruthy());
    expect(screen.queryByTestId("vault-all-photos")).toBeNull();
  });

  it("shows the Wi-Fi wait while the backfill is held on mobile data", async () => {
    openMemorySpace();
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-preparing-wifi")).toBeTruthy());
    expect(screen.getByText("We'll finish preparing photos when you're on Wi-Fi.")).toBeTruthy();
  });

  it("shows Preparing photos with the count while it runs on Wi-Fi", async () => {
    mockNet.type = "WIFI";
    const { mem } = openMemorySpace();
    mem.addFile("root", "p1", "a.jpg");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    useVault.getState().__setEngine({
      albumOps: () => mem.ops,
      lock: () => {},
      downloadFileTo: async (_f: string, _id: string, sink: (b: Uint8Array, i: number) => Promise<void>) => { await gate; await sink(new Uint8Array([1]), 0); return { totalSize: 1 }; },
    } as never);
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByText("Preparing photos 0/1")).toBeTruthy());
    release();
    await waitFor(() => expect(screen.getByTestId("vault-thumb-p1")).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId("vault-preparing")).toBeNull());
  });

  it("opens the original through the Vault file screen, with its real name", async () => {
    const { mem, ctx } = openMemorySpace();
    await ctx().store.addIndexEntries([photo(mem, "p1", "2026-07-12T10:00:00Z")]);
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-thumb-p1")).toBeTruthy());
    expect(screen.getByLabelText("Open photo July 12, 2026")).toBeTruthy();
    fireEvent.press(screen.getByTestId("vault-thumb-p1"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/vault/file", params: { spaceId: "ws-1", folderId: "root", entryId: "p1", name: "p1.jpg", size: "" } }));
  });

  it("draws no photo of a Space that the storage workspace chosen meanwhile does not have", async () => {
    const { mem, ctx } = openMemorySpace();
    await ctx().store.addIndexEntries([photo(mem, "p1", "2026-07-12T10:00:00Z")]);
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-thumb-p1")).toBeTruthy());
    act(() => useWorkspaceStore.setState({ activeId: "gw-2" }));
    expect(screen.queryByTestId("vault-photos-screen")).toBeNull();
    expect(screen.queryByTestId("vault-thumb-p1")).toBeNull();
    act(() => useWorkspaceStore.setState({ activeId: "gw-1" }));
    await waitFor(() => expect(screen.getByTestId("vault-thumb-p1")).toBeTruthy());
  });

  it("with the flag off: the unavailable state, and not one album call", async () => {
    mockWorkspaces.data = [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 0 }];
    const { mem } = openMemorySpace();
    renderWithClient(<PhotosScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-album-unavailable")).toBeTruthy());
    expect(screen.getByText("Album is not available in this workspace.")).toBeTruthy();
    expect(screen.queryByTestId("vault-photos-grid")).toBeNull();
    expect(screen.queryByTestId("vault-photos-empty")).toBeNull();
    await new Promise((r) => setTimeout(r, 10));
    expect(mem.calls).toEqual([]);
  });
});
