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
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockParams = { id: "ws-1", albumId: "" };
const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ push: mockPush, back: mockBack }),
  useFocusEffect: () => {},
  Stack: {
    // Renders the header's right slot, so the ⋯ button is in the tree.
    Screen: (props: { options?: { headerRight?: () => unknown } }) => (props.options?.headerRight?.() ?? null) as never,
  },
}));

import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { openMemorySpace, photo, renderWithClient } from "@/test-support/vaultAlbumScreen";
import { finishSheetDismissal } from "@/ui/sheetTesting";
import { toast } from "@/ui/toast";
import { AlbumLimitError } from "@/vault/album/format.generated";
import AlbumScreen from "./[albumId]";

async function seed(opts: { writable?: boolean; layout?: "gallery" | "story"; items?: string[] } = {}) {
  const { mem, ctx } = openMemorySpace({ writable: true });
  const store = ctx().store;
  await store.addIndexEntries([
    photo(mem, "a1", "2026-07-12T09:00:00Z"),
    photo(mem, "a2", "2026-07-12T18:00:00Z"),
    photo(mem, "b1", "2026-07-14T10:00:00Z"),
    photo(mem, "extra", "2026-08-01T10:00:00Z"),
  ]);
  const album = await store.createAlbum({ title: "Lisbon", layout: opts.layout ?? "gallery", items: opts.items ?? ["a1", "a2", "b1", "missing"] });
  mem.state.writable = opts.writable ?? true;
  mockParams.albumId = album.id;
  return { mem, store, album };
}

beforeEach(() => {
  mockWorkspaces.data = [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 1 }];
  mockPush.mockClear();
  mockBack.mockClear();
  (toast as jest.Mock).mockClear();
});

describe("Vault album screen", () => {
  it("Gallery draws the album's photos as day groups and skips an item not in the index", async () => {
    await seed();
    renderWithClient(<AlbumScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-album-gallery")).toBeTruthy());
    expect(screen.getByText("July 12, 2026")).toBeTruthy();
    expect(screen.getByText("July 14, 2026")).toBeTruthy();
    expect(screen.getByTestId("vault-thumb-a1")).toBeTruthy();
    expect(screen.queryByTestId("vault-thumb-missing")).toBeNull();
    expect(screen.queryByTestId("vault-thumb-extra")).toBeNull();
  });

  it("rename, change layout and delete (after the confirm) call the right ops", async () => {
    const { store, album } = await seed();
    const mutate = jest.spyOn(store, "mutateAlbum");
    const del = jest.spyOn(store, "deleteAlbum");
    renderWithClient(<AlbumScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-album-more")).toBeTruthy());

    fireEvent.press(screen.getByTestId("vault-album-more"));
    fireEvent.press(screen.getByText("Rename"));
    finishSheetDismissal();
    fireEvent.changeText(await screen.findByDisplayValue("Lisbon"), "Porto");
    fireEvent.press(screen.getByText("Save"));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "rename", title: "Porto" }));

    fireEvent.press(screen.getByTestId("vault-album-more"));
    fireEvent.press(screen.getByText("Change layout"));
    finishSheetDismissal();
    fireEvent.press(await screen.findByText("Story"));
    finishSheetDismissal();
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "layout", layout: "story" }));
    await waitFor(() => expect(screen.getByTestId("vault-album-story")).toBeTruthy());

    fireEvent.press(screen.getByTestId("vault-album-more"));
    fireEvent.press(screen.getByText("Delete album"));
    finishSheetDismissal();
    expect(await screen.findByText("Are you sure?")).toBeTruthy();
    expect(screen.getByText("We'll delete this album for everyone in this Space. The photos stay in the Space.")).toBeTruthy();
    expect(del).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(del).toHaveBeenCalledWith(album.id));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it("Add photos picks from the index, without the album's own photos, and adds them", async () => {
    const { store, album } = await seed();
    const mutate = jest.spyOn(store, "mutateAlbum");
    renderWithClient(<AlbumScreen />);
    fireEvent.press(await screen.findByTestId("vault-album-add"));
    const sheet = await screen.findByTestId("vault-add-photos-sheet");
    expect(sheet).toBeTruthy();
    expect(screen.getAllByTestId("vault-thumb-a1")).toHaveLength(1); // only the album's grid, not the sheet's
    fireEvent.press(screen.getAllByTestId("vault-thumb-extra")[0]!);
    fireEvent.press(screen.getByTestId("vault-add-photos-confirm"));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "add", fileIds: ["extra"] }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("We added 1 photo."));
  });

  it("long-press selects; Remove and Make cover call their ops", async () => {
    const { store, album } = await seed();
    const mutate = jest.spyOn(store, "mutateAlbum");
    renderWithClient(<AlbumScreen />);
    fireEvent(await screen.findByTestId("vault-thumb-a1"), "longPress");
    expect(screen.getByText("1 selected")).toBeTruthy();
    fireEvent.press(screen.getByTestId("vault-album-selection-cover"));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "cover", fileId: "a1" }));
    await waitFor(() => expect(screen.queryByTestId("vault-album-selection-bar")).toBeNull());

    fireEvent(screen.getByTestId("vault-thumb-a2"), "longPress");
    fireEvent.press(screen.getByTestId("vault-thumb-b1"));
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.getByTestId("vault-album-selection-cover").props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(screen.getByTestId("vault-album-selection-remove"));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "remove", fileIds: ["a2", "b1"] }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("We removed 2 photos from the album."));
  });

  it("Story: cover hero, and a day caption saves (cut at 280)", async () => {
    const { store, album } = await seed({ layout: "story" });
    const mutate = jest.spyOn(store, "mutateAlbum");
    renderWithClient(<AlbumScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-story-hero")).toBeTruthy());
    fireEvent.press(screen.getByTestId("vault-caption-add-2026-07-12"));
    const input = screen.getByTestId("vault-caption-input-2026-07-12");
    expect(input.props.maxLength).toBe(280);
    fireEvent.changeText(input, "x".repeat(281));
    fireEvent(screen.getByTestId("vault-caption-input-2026-07-12"), "submitEditing");
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "caption", day: "2026-07-12", text: "x".repeat(280) }));
    await waitFor(() => expect(screen.getByTestId("vault-caption-2026-07-12")).toBeTruthy());
    // Edit it again with the Save button.
    fireEvent.press(screen.getByTestId("vault-caption-2026-07-12"));
    fireEvent.changeText(screen.getByTestId("vault-caption-input-2026-07-12"), "Arrived");
    fireEvent.press(screen.getByTestId("vault-caption-save-2026-07-12"));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(album.id, { type: "caption", day: "2026-07-12", text: "Arrived" }));
  });

  it("a caption edit can be cancelled without a write", async () => {
    const { store } = await seed({ layout: "story" });
    const mutate = jest.spyOn(store, "mutateAlbum");
    renderWithClient(<AlbumScreen />);
    fireEvent.press(await screen.findByTestId("vault-caption-add-2026-07-14"));
    fireEvent.changeText(screen.getByTestId("vault-caption-input-2026-07-14"), "draft");
    fireEvent(screen.getByTestId("vault-caption-input-2026-07-14"), "blur");
    fireEvent.press(screen.getByTestId("vault-caption-cancel-2026-07-14"));
    fireEvent(screen.getByTestId("vault-caption-add-2026-07-14"), "press");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("read-only: no edit control at all, and the note shows", async () => {
    await seed({ writable: false, layout: "story" });
    renderWithClient(<AlbumScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-album-readonly")).toBeTruthy());
    expect(screen.queryByTestId("vault-album-more")).toBeNull();
    expect(screen.queryByTestId("vault-album-add")).toBeNull();
    expect(screen.queryByTestId("vault-caption-add-2026-07-12")).toBeNull();
    fireEvent(screen.getByTestId("vault-thumb-a1"), "longPress");
    expect(screen.queryByTestId("vault-album-selection-bar")).toBeNull();
  });

  it("a full album says so; any other failed write says saveError", async () => {
    const { store } = await seed();
    const mutate = jest.spyOn(store, "mutateAlbum");
    renderWithClient(<AlbumScreen />);
    mutate.mockRejectedValueOnce(new AlbumLimitError("full"));
    fireEvent(await screen.findByTestId("vault-thumb-a1"), "longPress");
    fireEvent.press(screen.getByTestId("vault-album-selection-cover"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("This album is full. An album holds up to 20,000 photos.", "error"));
    mutate.mockRejectedValueOnce(new Error("network"));
    await act(async () => { fireEvent.press(screen.getByTestId("vault-album-selection-cover")); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith("We couldn't save that change. Try again.", "error"));
  });

  it("a tap opens the original through the Vault file screen", async () => {
    await seed();
    renderWithClient(<AlbumScreen />);
    fireEvent.press(await screen.findByTestId("vault-thumb-b1"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/vault/file", params: expect.objectContaining({ spaceId: "ws-1", entryId: "b1", name: "b1.jpg" }) }));
  });

  it("draws nothing of an album whose Space the storage workspace chosen meanwhile does not have", async () => {
    await seed();
    renderWithClient(<AlbumScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-thumb-a1")).toBeTruthy());
    expect(screen.getByTestId("vault-album-more")).toBeTruthy();
    act(() => useWorkspaceStore.setState({ activeId: "gw-2" }));
    expect(screen.queryByTestId("vault-thumb-a1")).toBeNull();
    expect(screen.queryByTestId("vault-album-more")).toBeNull();
    act(() => useWorkspaceStore.setState({ activeId: "gw-1" }));
    await waitFor(() => expect(screen.getByTestId("vault-thumb-a1")).toBeTruthy());
  });

  it("with the flag off: the unavailable state, and not one album call", async () => {
    mockWorkspaces.data = [{ id: "gw-1", album_enabled: 1, album_vault_enabled: 0 }];
    const { mem } = openMemorySpace();
    mockParams.albumId = "al_x";
    renderWithClient(<AlbumScreen />);
    await waitFor(() => expect(screen.getByTestId("vault-album-unavailable")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 10));
    expect(mem.calls).toEqual([]);
  });
});
