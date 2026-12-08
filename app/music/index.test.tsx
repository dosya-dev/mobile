import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MusicScreen from "./index";
import { getLibrary, getMusicHome, listMusic } from "@/music/api";
import { playMusicQueue } from "@/player/controller";
import { useMusicListPinStore } from "@/music/offline";
import { useOfflineStore } from "@/offline/offlineStore";

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));

let mockState: "loading" | "on" | "off" = "on";
jest.mock("@/music/useMusicEnabled", () => ({
  useMusicState: () => mockState,
  useMusicEnabled: () => mockState === "on",
  useMusicWorkspace: () => "w1",
}));
jest.mock("@/music/api", () => ({ ...jest.requireActual("@/music/api"), listMusic: jest.fn(), getLibrary: jest.fn(), getMusicHome: jest.fn() }));
jest.mock("@/player/controller", () => ({ playMusicQueue: jest.fn() }));
jest.mock("@/music/offline", () => {
  const actual = jest.requireActual("@/music/offline");
  // The real mirror loads from SQLite; the tests set it directly.
  return { ...actual, useMusicListPins: () => actual.useMusicListPinStore((st: { byList: Record<string, string[]> }) => st.byList) };
});
jest.mock("@/workspace/usePermissions", () => ({ usePermissions: () => ({ can: () => true }) }));

const mockLists = listMusic as jest.Mock;
const mockLib = getLibrary as jest.Mock;
const mockHome = getMusicHome as jest.Mock;
const mockPlay = playMusicQueue as jest.Mock;

const list = (id: string, title: string, n: number, kind: "playlist" | "album" = "playlist") => ({
  id, kind, title, song_count: n, duration_ms: 600_000, cover_file_ids: [], is_shared: false, access: "owner", artist: null,
});
const song = (id: string) => ({ file_id: id, name: `${id}.mp3`, folder_id: null, extension: "mp3", size_bytes: 1, created_at: 1, title: `Song ${id}`, artist: "Ann" });

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><MusicScreen /></QueryClientProvider>);
}
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });
beforeEach(() => {
  jest.clearAllMocks();
  mockState = "on";
  mockParams = {};
  mockLists.mockResolvedValue([]);
  mockHome.mockResolvedValue({ recent: [], counts: { songs: 0, favourites: 0, recently_added: 0, most_played: 0, missing_tags: 0 } });
  mockLib.mockResolvedValue({ view: "songs", items: [], next_cursor: null, total: 0, truncated: false });
  useMusicListPinStore.setState({ byList: {} });
  useOfflineStore.setState({ savedFileIds: new Set() });
});

describe("Music screen", () => {
  it("shows playlists with counts", async () => {
    mockParams = { tab: "playlists" };
    mockLists.mockResolvedValue([list("p1", "Road trip", 12), list("p2", "Solo", 1)]);
    renderScreen();
    expect(await screen.findByText("Road trip")).toBeTruthy();
    expect(screen.getByText(/12 songs/)).toBeTruthy();
    expect(screen.getByText(/1 song\b/)).toBeTruthy();
    fireEvent.press(screen.getByTestId("music-list-p1"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/music/lists/[id]", params: { id: "p1" } });
  });

  it("marks a playlist downloaded only when every song it saved offline is on the phone", async () => {
    mockParams = { tab: "playlists" };
    mockLists.mockResolvedValue([list("p1", "Road trip", 2), list("p2", "Solo", 1), list("p3", "Never saved", 1)]);
    useMusicListPinStore.setState({ byList: { p1: ["a", "b"], p2: ["c", "d"] } });
    useOfflineStore.setState({ savedFileIds: new Set(["a", "b", "c"]) });
    renderScreen();
    await screen.findByText("Road trip");
    expect(screen.getByTestId("music-list-p1").props.accessibilityLabel).toMatch(/Downloaded$/);
    expect(screen.getByTestId("music-list-p2").props.accessibilityLabel).not.toMatch(/Downloaded/);
    expect(screen.getByTestId("music-list-p3").props.accessibilityLabel).not.toMatch(/Downloaded/);
  });

  it("Listen now shows the jump-back grid from home.recent", async () => {
    mockHome.mockResolvedValue({
      recent: [{ kind: "list", list: list("p1", "Road trip", 3) }, { kind: "song", song: song("s9") }],
      counts: { songs: 2, favourites: 0, recently_added: 0, most_played: 0, missing_tags: 0 },
    });
    renderScreen();
    expect(await screen.findByText("Road trip")).toBeTruthy();
    expect(screen.getByText("Song s9")).toBeTruthy();
  });

  it("Songs tab pages and plays from the tapped song", async () => {
    mockParams = { tab: "songs" };
    mockLib.mockResolvedValue({ view: "songs", items: ["a", "b", "c", "d"].map(song), next_cursor: null, total: 4, truncated: false });
    renderScreen();
    fireEvent.press(await screen.findByTestId("music-song-c"));
    expect(mockPlay).toHaveBeenCalledTimes(1);
    const [tracks, start] = mockPlay.mock.calls[0];
    expect(tracks.map((t: { fileId: string }) => t.fileId)).toEqual(["a", "b", "c", "d"]);
    expect(start).toBe("c");
  });

  it("Songs tab greys out a song this iPhone can't play", async () => {
    const { Platform, StyleSheet } = require("react-native");
    const was = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    try {
      mockParams = { tab: "songs" };
      mockLib.mockResolvedValue({ view: "songs", items: [song("a"), { ...song("b"), name: "b.opus", extension: "opus" }], next_cursor: null, total: 2, truncated: false });
      renderScreen();
      const opacity = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style)?.opacity;
      await screen.findByTestId("music-song-b");
      expect(opacity("music-song-b")).toBe(0.4);
      expect(opacity("music-song-a")).toBe(1);
    } finally {
      Object.defineProperty(Platform, "OS", { value: was, configurable: true });
    }
  });

  it("Songs search goes to q", async () => {
    mockParams = { tab: "songs" };
    renderScreen();
    await screen.findByTestId("music-songs");
    fireEvent.press(screen.getByTestId("music-search-button"));
    fireEvent.changeText(screen.getByTestId("music-search-input"), "blue");
    await waitFor(() => expect(mockLib).toHaveBeenCalledWith("w1", expect.objectContaining({ view: "songs", q: "blue" })));
  });

  it("Albums tab lists yours above tag albums", async () => {
    mockParams = { tab: "albums" };
    mockLists.mockResolvedValue([list("a1", "My mix", 5, "album")]);
    mockLib.mockResolvedValue({ view: "albums", items: [{ key: "k1", album: "Blue", artist: "Ann", year: 2020, song_count: 9, duration_ms: 1, cover_file_id: "c1" }], next_cursor: null, total: 1, truncated: false });
    renderScreen();
    expect(await screen.findByText("My mix")).toBeTruthy();
    expect(await screen.findByText("Blue")).toBeTruthy();
    fireEvent.press(screen.getByTestId("music-tag-album-k1"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/music/albums/[key]", params: { key: "k1" } });
  });

  it("library shows off state on 404", async () => {
    mockState = "off";
    renderScreen();
    expect(await screen.findByTestId("music-off")).toBeTruthy();
  });

  it("shows the off state when the server answers music is not enabled", async () => {
    const { ApiError } = jest.requireActual("@/api/errors");
    mockParams = { tab: "songs" };
    mockLib.mockRejectedValue(new ApiError("music_not_enabled", 404, "music_not_enabled", undefined, { error: "music_not_enabled" }));
    renderScreen();
    expect(await screen.findByTestId("music-off")).toBeTruthy();
  });
});
