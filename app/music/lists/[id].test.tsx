import { ApiError } from "@/api/errors";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ListScreen from "./[id]";
import { addItems, deleteMusicList, getLibrary, getMembers, setMembers, getMusicList, listItems, reorderItems, removeItems, StaleOrderError } from "@/music/api";
import { toast } from "@/ui/toast";
import { finishSheetDismissal } from "@/ui/sheetTesting";
import { removeListOffline, saveListOffline, useMusicListPinStore } from "@/music/offline";
import { useOfflineStore } from "@/offline/offlineStore";

const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn(), back: mockBack, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: "L1" }),
}));
jest.mock("@/music/useMusicEnabled", () => ({ useMusicState: () => "on", useMusicEnabled: () => true, useMusicWorkspace: () => "w1" }));
jest.mock("@/music/api", () => ({
  ...jest.requireActual("@/music/api"),
  getMusicList: jest.fn(), listItems: jest.fn(), addItems: jest.fn(), removeItems: jest.fn(), reorderItems: jest.fn(), deleteMusicList: jest.fn(), getLibrary: jest.fn(), getMembers: jest.fn(), setMembers: jest.fn(),
}));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1", name: "Acme" }] }) }));
jest.mock("@/player/controller", () => ({ playMusicQueue: jest.fn(), toggleShuffle: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/music/offline", () => {
  const actual = jest.requireActual("@/music/offline");
  return {
    ...actual,
    // The real mirror loads from SQLite; the screen tests set it directly.
    useMusicListPins: () => actual.useMusicListPinStore((st: { byList: Record<string, string[]> }) => st.byList),
    saveListOffline: jest.fn(),
    removeListOffline: jest.fn(),
  };
});

const mockGet = getMusicList as jest.Mock;
const mockItems = listItems as jest.Mock;

const detail = (access: string, kind = "playlist") => ({
  list: { id: "L1", kind, title: "Road trip", description: null, artist: "Ann", genre: "Pop", release_date: "2020-05-01", access, song_count: 3, duration_ms: 600_000, cover_file_ids: ["a"], cover_file_id: null, is_shared: false },
  members: [],
  home_folder: null,
});
const item = (id: string, position: number) => ({ file_id: id, position, added_by: "u", added_at: 1, name: `${id}.mp3`, size_bytes: 1, extension: "mp3", meta: { title: `Song ${id}`, artist: "Ann" } });
const lib = (ids: string[]) => ({ view: "songs", items: ids.map((id) => ({ file_id: id, name: `${id}.mp3`, folder_id: null, extension: "mp3", size_bytes: 1, created_at: 1, title: `Song ${id}` })), next_cursor: null, total: ids.length, truncated: false });

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><ListScreen /></QueryClientProvider>);
}
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });
beforeEach(() => {
  jest.clearAllMocks();
  mockItems.mockResolvedValue({ items: [item("a", 0), item("b", 1), item("c", 2)], hiddenCount: 0 });
  (reorderItems as jest.Mock).mockResolvedValue(undefined);
  (addItems as jest.Mock).mockResolvedValue(2);
  (removeItems as jest.Mock).mockResolvedValue(1);
  (deleteMusicList as jest.Mock).mockResolvedValue(undefined);
  (getLibrary as jest.Mock).mockResolvedValue(lib(["a", "x", "y"]));
  (getMembers as jest.Mock).mockResolvedValue([]);
  useMusicListPinStore.setState({ byList: {} });
  useOfflineStore.setState({ savedFileIds: new Set() });
});

describe("Playlist and album page", () => {
  it("a failed read is the error state with Try again, not \"couldn't find\"", async () => {
    mockGet.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(detail("viewer"));
    renderIt();
    expect(await screen.findByTestId("music-list-detail-error")).toBeTruthy();
    expect(screen.queryByText("We couldn’t find this playlist")).toBeNull();
    fireEvent.press(screen.getByTestId("music-list-detail-error-retry"));
    expect(await screen.findByTestId("music-list-songs")).toBeTruthy();
  });

  it("a 404 says the playlist is gone, without a retry", async () => {
    mockGet.mockRejectedValue(new ApiError("not found", 404));
    renderIt();
    expect(await screen.findByTestId("music-list-missing")).toBeTruthy();
    expect(screen.getByText("We couldn’t find this playlist")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("viewer sees no edit controls", async () => {
    mockGet.mockResolvedValue(detail("viewer"));
    renderIt();
    expect(await screen.findByText("Song a")).toBeTruthy();
    expect(screen.queryByTestId("music-add-songs")).toBeNull();
    expect(screen.queryByTestId("music-song-menu-a")).toBeNull();
    expect(screen.queryByTestId("music-delete-list")).toBeNull();
    expect(screen.getByTestId("music-play")).toBeTruthy();
    expect(screen.queryByTestId("music-share")).toBeNull();
  });

  it("only the owner can share, and Done saves the member list", async () => {
    mockGet.mockResolvedValueOnce(detail("editor"));
    const first = renderIt();
    await screen.findByText("Song a");
    expect(screen.queryByTestId("music-share")).toBeNull();
    first.unmount();
    mockGet.mockResolvedValue(detail("owner"));
    (setMembers as jest.Mock).mockResolvedValue([]);
    renderIt();
    fireEvent.press(await screen.findByTestId("music-share"));
    expect(await screen.findByText("Share “Road trip”")).toBeTruthy();
    fireEvent(screen.getByTestId("members-everyone"), "valueChange", true);
    fireEvent.press(screen.getByTestId("members-save"));
    await waitFor(() => expect(setMembers).toHaveBeenCalledWith("w1", "L1", [{ principal_type: "workspace", principal_id: "w1", role: "viewer" }], []));
  });

  describe("Share next to another window", () => {
    const person = (id: string, role = "viewer") => ({ principal_type: "user", principal_id: id, role });
    const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
    const openShare = async () => { fireEvent.press(await screen.findByTestId("music-share")); await flush(); };
    const save = async () => { fireEvent.press(screen.getByTestId("members-save")); await flush(); };

    it("asks who has access each time it opens: somebody removed elsewhere is not shown and not sent", async () => {
      mockGet.mockResolvedValue({ ...detail("owner"), members: [person("u_ann"), person("u_bob")] });
      (getMembers as jest.Mock).mockResolvedValue([person("u_bob", "contributor")]); // another window removed Ann and changed Bob's role
      (setMembers as jest.Mock).mockResolvedValue([person("u_bob", "editor")]);
      renderIt();
      await openShare();
      expect(getMembers).toHaveBeenCalledWith("w1", "L1");
      expect(screen.queryByTestId("members-person-u_ann")).toBeNull();
      expect(screen.getByTestId("members-role-u_bob-contributor").props.accessibilityState.checked).toBe(true);
      fireEvent.press(screen.getByTestId("members-role-u_bob-editor"));
      await save();
      expect(setMembers).toHaveBeenCalledWith("w1", "L1", [person("u_bob", "editor")], [person("u_bob", "contributor")]);
      await openShare();
      expect(getMembers).toHaveBeenCalledTimes(2);
    });

    it("works from the list it has when asking again fails, and the playlist behind it stays", async () => {
      mockGet.mockResolvedValue({ ...detail("owner"), members: [person("u_ann")] });
      (getMembers as jest.Mock).mockRejectedValue(new Error("offline"));
      (setMembers as jest.Mock).mockResolvedValue([]);
      renderIt();
      await openShare();
      expect(screen.getByTestId("music-list-songs", { includeHiddenElements: true })).toBeTruthy();
      fireEvent.press(screen.getByTestId("members-remove-u_ann"));
      await save();
      expect(setMembers).toHaveBeenCalledWith("w1", "L1", [], [person("u_ann")]);
    });

    it("an answer asked for before a save does not bring back who that save took off", async () => {
      let answer: (list: unknown) => void = () => {};
      mockGet.mockResolvedValue({ ...detail("owner"), members: [person("u_ann")] });
      (getMembers as jest.Mock).mockReturnValueOnce(new Promise((r) => { answer = r; })).mockReturnValue(new Promise(() => {}));
      (setMembers as jest.Mock).mockResolvedValue([]);
      renderIt();
      await openShare();
      fireEvent.press(screen.getByTestId("members-remove-u_ann"));
      mockGet.mockResolvedValue(detail("owner"));
      await save();
      await act(async () => { answer([person("u_ann")]); });
      await openShare();
      expect(screen.queryByTestId("members-person-u_ann")).toBeNull();
    });

    it("a playlist another window filled up: says so, reads who has access again and goes on from there", async () => {
      mockGet.mockResolvedValue({ ...detail("owner"), members: [person("u_ann"), person("u_bob")] });
      (getMembers as jest.Mock).mockResolvedValue([person("u_ann"), person("u_bob")]);
      (setMembers as jest.Mock).mockRejectedValueOnce(new ApiError("At most 100 members", 400, "too_many_members")).mockResolvedValue([]);
      renderIt();
      await openShare();
      fireEvent.press(screen.getByTestId("members-role-u_bob-editor"));
      (getMembers as jest.Mock).mockResolvedValue([person("u_bob"), person("u_eve", "contributor")]);
      await save();
      expect(toast).toHaveBeenLastCalledWith("This list is shared with as many people as it can be (100). Remove someone to add another.", "error");
      expect(screen.queryByTestId("members-person-u_ann")).toBeNull();
      await save();
      expect(setMembers).toHaveBeenLastCalledWith("w1", "L1", [person("u_bob", "editor"), person("u_eve", "contributor")], [person("u_bob"), person("u_eve", "contributor")]);
      expect(screen.queryByTestId("members-sheet")).toBeNull();
    });
  });

  it("editor reorder sends full id list", async () => {
    mockGet.mockResolvedValue(detail("editor"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-song-menu-b"));
    fireEvent.press(await screen.findByLabelText("Move up"));
    finishSheetDismissal();
    await waitFor(() => expect(reorderItems).toHaveBeenCalledWith("w1", "L1", ["b", "a", "c"]));
    expect(screen.queryByTestId("music-delete-list")).toBeNull();
  });

  it("stale order refetches", async () => {
    mockGet.mockResolvedValue(detail("editor"));
    (reorderItems as jest.Mock).mockRejectedValue(new StaleOrderError());
    renderIt();
    fireEvent.press(await screen.findByTestId("music-song-menu-b"));
    fireEvent.press(await screen.findByLabelText("Move down"));
    finishSheetDismissal();
    await waitFor(() => expect(toast).toHaveBeenCalledWith("This playlist changed. We reloaded it, so try again.", "error"));
    await waitFor(() => expect(mockItems.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("hidden songs: note shown and reorder still sends the visible ids", async () => {
    mockGet.mockResolvedValue(detail("editor"));
    mockItems.mockResolvedValue({ items: [item("a", 0), item("b", 2)], hiddenCount: 2 });
    renderIt();
    expect(await screen.findByText("2 songs you can’t open are not shown.")).toBeTruthy();
    fireEvent.press(await screen.findByTestId("music-song-menu-b"));
    fireEvent.press(await screen.findByLabelText("Move up"));
    finishSheetDismissal();
    await waitFor(() => expect(reorderItems).toHaveBeenCalledWith("w1", "L1", ["b", "a"]));
  });

  it("editor removes a song", async () => {
    mockGet.mockResolvedValue(detail("editor"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-song-menu-c"));
    fireEvent.press(await screen.findByLabelText("Remove from playlist"));
    finishSheetDismissal();
    await waitFor(() => expect(removeItems).toHaveBeenCalledWith("w1", "L1", ["c"]));
  });

  it("add songs posts selected ids in order", async () => {
    mockGet.mockResolvedValue(detail("contributor"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-add-songs"));
    fireEvent.press(await screen.findByTestId("add-song-y"));
    fireEvent.press(await screen.findByTestId("add-song-x"));
    fireEvent.press(screen.getByTestId("add-songs-confirm"));
    await waitFor(() => expect(addItems).toHaveBeenCalledWith("w1", "L1", ["y", "x"]));
  });

  it("a song already in the list cannot be picked again", async () => {
    mockGet.mockResolvedValue(detail("contributor"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-add-songs"));
    fireEvent.press(await screen.findByTestId("add-song-a"));
    expect(screen.getByTestId("add-songs-confirm").props.accessibilityState?.disabled).toBeTruthy();
  });

  it("owner delete of playlist confirms with Are you sure", async () => {
    mockGet.mockResolvedValue(detail("owner"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-delete-list"));
    expect(await screen.findByText("Are you sure?")).toBeTruthy();
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(deleteMusicList).toHaveBeenCalledWith("w1", "L1", false));
  });

  it("deleting the list lets its offline songs go before leaving the page", async () => {
    mockGet.mockResolvedValue(detail("owner"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-delete-list"));
    fireEvent.press(await screen.findByTestId("confirm"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(removeListOffline).toHaveBeenCalledWith("L1", expect.arrayContaining([expect.objectContaining({ file_id: "a" })]));
    expect((removeListOffline as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(mockBack.mock.invocationCallOrder[0]);
  });

  it("greys out a song this iPhone can't play", async () => {
    const { Platform } = require("react-native");
    const was = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    try {
      mockItems.mockResolvedValue({ items: [item("a", 0), { ...item("b", 1), name: "b.opus", extension: "opus" }], hiddenCount: 0 });
      mockGet.mockResolvedValue(detail("viewer"));
      renderIt();
      expect(await screen.findByTestId("music-item-unplayable-b")).toBeTruthy();
      expect(screen.queryByTestId("music-item-unplayable-a")).toBeNull();
    } finally {
      Object.defineProperty(Platform, "OS", { value: was, configurable: true });
    }
  });

  it("owner delete of album asks keep_folder", async () => {
    mockGet.mockResolvedValue(detail("owner", "album"));
    renderIt();
    fireEvent.press(await screen.findByTestId("music-delete-list"));
    expect(await screen.findByText("Are you sure?")).toBeTruthy();
    fireEvent.press(screen.getByTestId("confirm"));
    fireEvent.press(await screen.findByLabelText("Delete album, keep its folder"));
    finishSheetDismissal();
    await waitFor(() => expect(deleteMusicList).toHaveBeenCalledWith("w1", "L1", true));
  });

  it("album header shows artist, year, genre and track count", async () => {
    mockGet.mockResolvedValue(detail("viewer", "album"));
    renderIt();
    expect(await screen.findByText("Ann · 2020 · Pop")).toBeTruthy();
    expect(screen.getByText(/3 songs/)).toBeTruthy();
  });

  it("album rows keep their track number and show each song's cover", async () => {
    mockGet.mockResolvedValue(detail("viewer", "album"));
    renderIt();
    const row = await screen.findByTestId("music-item-a");
    expect(within(row).getByText("1")).toBeTruthy();
    expect(within(row).queryAllByTestId(/^music-cover/).length).toBeGreaterThan(0);
  });

  describe("Save offline", () => {
    const holds = (ids: string[]) => act(() => { useMusicListPinStore.setState({ byList: ids.length ? { L1: ids } : {} }); });
    const onPhone = (ids: string[]) => act(() => { useOfflineStore.setState({ savedFileIds: new Set(ids) }); });

    it("saves every song and reports N of M", async () => {
      mockGet.mockResolvedValue(detail("viewer"));
      (saveListOffline as jest.Mock).mockImplementation(async () => {
        useMusicListPinStore.setState({ byList: { L1: ["a", "b", "c"] } });
        return { saved: 3, failed: 0, failures: [] };
      });
      renderIt();
      expect(await screen.findByText("Save offline")).toBeTruthy();
      expect(screen.getByText("0 of 3 on this phone · 0 B")).toBeTruthy();
      expect(screen.getByTestId("music-offline-switch").props.value).toBe(false);
      fireEvent(screen.getByTestId("music-offline-switch"), "valueChange", true);
      await waitFor(() => expect(saveListOffline).toHaveBeenCalledWith("w1", { id: "L1" }, expect.arrayContaining([expect.objectContaining({ file_id: "a" })])));
      await waitFor(() => expect(screen.getByTestId("music-offline-switch").props.value).toBe(true));
      // Pinned is not saved: the count moves only as songs land on the phone.
      expect(screen.getByText("0 of 3 on this phone · 0 B")).toBeTruthy();
      await onPhone(["a", "b", "c"]);
      expect(screen.getByText("3 of 3 on this phone · 3 B")).toBeTruthy();
      expect(screen.queryByTestId("music-offline-retry")).toBeNull();
    });

    it("partial save reports count", async () => {
      mockGet.mockResolvedValue(detail("viewer"));
      (saveListOffline as jest.Mock).mockImplementation(async () => {
        useMusicListPinStore.setState({ byList: { L1: ["a", "b"] } });
        useOfflineStore.setState({ savedFileIds: new Set(["a", "b"]) });
        return { saved: 2, failed: 1, failures: [{ fileId: "c", reason: "error" }] };
      });
      renderIt();
      fireEvent(await screen.findByTestId("music-offline-switch"), "valueChange", true);
      expect(await screen.findByText("2 of 3 on this phone · 2 B")).toBeTruthy();
      expect(screen.getByText("1 song isn’t saved.")).toBeTruthy();
      (saveListOffline as jest.Mock).mockClear();
      fireEvent.press(screen.getByTestId("music-offline-retry"));
      await waitFor(() => expect(saveListOffline).toHaveBeenCalledTimes(1));
    });

    it("turning it off removes the list's offline songs", async () => {
      mockGet.mockResolvedValue(detail("viewer"));
      renderIt();
      await screen.findByText("Save offline");
      await holds(["a", "b", "c"]);
      await onPhone(["a", "b", "c"]);
      expect(screen.getByTestId("music-offline-switch").props.value).toBe(true);
      (removeListOffline as jest.Mock).mockImplementation(async () => { useMusicListPinStore.setState({ byList: {} }); });
      fireEvent(screen.getByTestId("music-offline-switch"), "valueChange", false);
      await waitFor(() => expect(removeListOffline).toHaveBeenCalledWith("L1", expect.any(Array)));
      await waitFor(() => expect(screen.getByTestId("music-offline-switch").props.value).toBe(false));
    });

    it("restricted songs show as can't be saved, without Retry", async () => {
      mockGet.mockResolvedValue(detail("viewer"));
      (saveListOffline as jest.Mock).mockImplementation(async () => {
        useMusicListPinStore.setState({ byList: { L1: ["a", "b"] } });
        return { saved: 2, failed: 1, failures: [{ fileId: "c", reason: "restricted" }] };
      });
      renderIt();
      fireEvent(await screen.findByTestId("music-offline-switch"), "valueChange", true);
      expect(await screen.findByText("1 song can’t be saved offline.")).toBeTruthy();
      expect(screen.queryByTestId("music-offline-retry")).toBeNull();
    });

    it("when every song fails the switch stays on with Retry", async () => {
      mockGet.mockResolvedValue(detail("viewer"));
      (saveListOffline as jest.Mock).mockResolvedValue({ saved: 0, failed: 3, failures: ["a", "b", "c"].map((fileId) => ({ fileId, reason: "error" })) });
      renderIt();
      fireEvent(await screen.findByTestId("music-offline-switch"), "valueChange", true);
      expect(await screen.findByText("3 songs aren’t saved.")).toBeTruthy();
      expect(screen.getByTestId("music-offline-switch").props.value).toBe(true);
      expect(screen.getByTestId("music-offline-retry")).toBeTruthy();
    });

    it("a song added after saving shows Retry", async () => {
      mockGet.mockResolvedValue(detail("viewer"));
      renderIt();
      await screen.findByText("Save offline");
      await holds(["a", "b"]);
      expect(screen.getByText("1 song isn’t saved.")).toBeTruthy();
    });
  });
});

describe("Playlist empty and error states", () => {
  it("an empty playlist says so and offers Add songs to an editor", async () => {
    mockGet.mockResolvedValue(detail("editor"));
    mockItems.mockResolvedValue({ items: [], hiddenCount: 0 });
    renderIt();
    expect(await screen.findByTestId("music-list-empty")).toBeTruthy();
    expect(screen.getByText("Songs you add to this playlist show up here.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("music-list-empty-primary"));
    expect(await screen.findByTestId("add-songs-search")).toBeTruthy();
  });

  it("a viewer gets no Add songs on an empty playlist", async () => {
    mockGet.mockResolvedValue(detail("viewer"));
    mockItems.mockResolvedValue({ items: [], hiddenCount: 0 });
    renderIt();
    expect(await screen.findByTestId("music-list-empty")).toBeTruthy();
    expect(screen.queryByTestId("music-list-empty-primary")).toBeNull();
  });

  it("failed songs show the error state, not 'No songs yet', and Try again reads again", async () => {
    mockGet.mockResolvedValue(detail("editor"));
    mockItems.mockRejectedValueOnce(new Error("offline"));
    renderIt();
    expect(await screen.findByText("We couldn't load these songs")).toBeTruthy();
    expect(screen.queryByTestId("music-list-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("music-list-error-retry"));
    expect(await screen.findByText("Song a")).toBeTruthy();
  });
});
