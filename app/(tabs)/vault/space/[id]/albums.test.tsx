jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
jest.mock("expo-network", () => ({
  getNetworkStateAsync: jest.fn(async () => ({ type: "CELLULAR", isConnected: true })),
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
import AlbumsScreen from "./albums";

beforeEach(() => {
  mockPush.mockClear();
  mockWorkspaces.data = [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 1 }];
});

describe("Vault Albums screen", () => {
  it("shows the empty state with the privacy note", async () => {
    openMemorySpace();
    renderWithClient(<AlbumsScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-albums-empty")).toBeTruthy());
    expect(screen.getByText("No albums yet")).toBeTruthy();
    expect(screen.getByTestId("vault-albums-privacy").props.children).toBe(
      "Album titles, thumbnails, photo dates and locations are encrypted like your files. We can see only that a few more encrypted files exist.",
    );
    expect(screen.queryByTestId("vault-album-readonly")).toBeNull();
  });

  it("a failed albums read shows the error state, not \"no albums\", and Try again re-reads", async () => {
    const { ctx } = openMemorySpace();
    const list = jest.spyOn(ctx().store, "listAlbums").mockRejectedValueOnce(new Error("offline"));
    renderWithClient(<AlbumsScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-albums-error")).toBeTruthy());
    expect(screen.queryByTestId("vault-albums-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("vault-albums-error-retry"));
    await waitFor(() => expect(screen.getByTestId("vault-albums-empty")).toBeTruthy());
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("New album sends { title, layout }, says who sees it, and opens the album", async () => {
    const { ctx } = openMemorySpace();
    renderWithClient(<AlbumsScreen />);
    fireEvent.press(await screen.findByTestId("vault-new-album"));
    expect(screen.getByText("Everyone in this Space sees this album.")).toBeTruthy();
    expect(screen.getByText("Gallery")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("vault-new-album-title"), "  Lisbon 2026 ");
    fireEvent.press(screen.getByTestId("vault-layout-story"));
    const spy = jest.spyOn(ctx().store, "createAlbum");
    fireEvent.press(screen.getByTestId("vault-new-album-create"));
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ title: "Lisbon 2026", layout: "story" }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/vault/space/[id]/album/[albumId]", params: { id: "ws-1", albumId: expect.stringMatching(/^al_/) } }));
  });

  it("lists albums with their layout and only the photos still in the index", async () => {
    const { mem, ctx } = openMemorySpace();
    const store = ctx().store;
    await store.addIndexEntries([photo(mem, "p1", "2026-07-12T10:00:00Z")]);
    const a = await store.createAlbum({ title: "Summer", layout: "gallery", items: ["p1", "gone"] });
    renderWithClient(<AlbumsScreen />);
    await waitFor(() => expect(screen.getByText("Summer")).toBeTruthy());
    expect(screen.getByText("1 photo")).toBeTruthy();
    expect(screen.getByText("Gallery")).toBeTruthy();
    fireEvent.press(screen.getByTestId(`vault-album-${a.id}`));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/vault/space/[id]/album/[albumId]", params: { id: "ws-1", albumId: a.id } });
  });

  it("read-only: no New album, and the note shows", async () => {
    openMemorySpace({ writable: false });
    renderWithClient(<AlbumsScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-albums-empty")).toBeTruthy());
    expect(screen.queryByTestId("vault-new-album")).toBeNull();
    expect(screen.getByTestId("vault-album-readonly")).toBeTruthy();
    expect(screen.getByText("You can view albums in this Space, but you can't change them on this device.")).toBeTruthy();
  });

  it("draws no album of a Space that the storage workspace chosen meanwhile does not have", async () => {
    const { ctx } = openMemorySpace();
    await ctx().store.createAlbum({ title: "Summer", layout: "gallery", items: [] });
    renderWithClient(<AlbumsScreen />);
    await waitFor(() => expect(screen.getByText("Summer")).toBeTruthy());
    act(() => useWorkspaceStore.setState({ activeId: "gw-2" }));
    expect(screen.queryByText("Summer")).toBeNull();
    expect(screen.queryByTestId("vault-new-album")).toBeNull();
    act(() => useWorkspaceStore.setState({ activeId: "gw-1" }));
    await waitFor(() => expect(screen.getByText("Summer")).toBeTruthy());
  });

  it("with the flag off: the unavailable state, and not one album call", async () => {
    mockWorkspaces.data = [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 0 }];
    const { mem } = openMemorySpace();
    renderWithClient(<AlbumsScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-album-unavailable")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 10));
    expect(mem.calls).toEqual([]);
  });
});
