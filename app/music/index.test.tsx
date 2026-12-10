import { act, configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MusicScreen from "./index";

// The screen reads the intro flag before it draws a tab, one more async step: give the finders room on a busy machine.
configure({ asyncUtilTimeout: 5000 });
import { getLibrary, getMusicHome, listMusic } from "@/music/api";
import { playMusicQueue } from "@/player/controller";
import { useMusicListPinStore } from "@/music/offline";
import { useOfflineStore } from "@/offline/offlineStore";

const mockPush = jest.fn();
const mockNavigate = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: mockBack, navigate: mockNavigate, setParams: jest.fn() }),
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
let mockPerms: Record<string, boolean> | null = null;
jest.mock("@/workspace/usePermissions", () => ({ usePermissions: () => ({ can: (p: string) => (mockPerms ? !!mockPerms[p] : true), rootFolderId: null }) }));
let mockSeen = true;
const mockMarkSeen = jest.fn();
jest.mock("@/music/introSeen", () => ({
  hasSeenMusicIntro: () => Promise.resolve(mockSeen),
  markMusicIntroSeen: (ws: string) => mockMarkSeen(ws),
}));
const mockPickDocuments = jest.fn();
jest.mock("@/upload/pickers", () => ({ ...jest.requireActual("@/upload/pickers"), pickDocuments: (...a: unknown[]) => mockPickDocuments(...a) }));
const mockStartFromPicker = jest.fn();
jest.mock("@/upload/startFromPicker", () => ({ startFromPicker: (...a: unknown[]) => mockStartFromPicker(...a) }));
const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: (...a: unknown[]) => mockApiRequest(...a) }));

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
  mockSeen = true;
  mockPerms = null;
  mockHome.mockResolvedValue({ recent: [], counts: { songs: 3, favourites: 0, recently_added: 0, most_played: 0, missing_tags: 0 } });
  mockApiRequest.mockResolvedValue({ ok: true, folder: { id: "fold_music" } });
  mockStartFromPicker.mockResolvedValue(undefined);
  mockPickDocuments.mockResolvedValue([]);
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

  it("a failed Playlists read shows the error state, not the empty copy, and Try again re-reads", async () => {
    mockParams = { tab: "playlists" };
    mockLists.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([]);
    renderScreen();
    expect(await screen.findByTestId("music-error")).toBeTruthy();
    expect(screen.queryByText("No playlists yet")).toBeNull();
    fireEvent.press(screen.getByTestId("music-error-retry"));
    expect(await screen.findByTestId("music-playlists-empty")).toBeTruthy();
    expect(mockLists.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("no playlists: the empty state with New playlist as the next step", async () => {
    mockParams = { tab: "playlists" };
    renderScreen();
    expect(await screen.findByText("No playlists yet")).toBeTruthy();
    expect(screen.getByTestId("music-new-empty")).toBeTruthy();
  });

  it("Listen now with nothing played says so with a line of help", async () => {
    renderScreen();
    expect(await screen.findByTestId("music-recent-empty")).toBeTruthy();
    expect(screen.getByText("Songs and playlists you play show up here.")).toBeTruthy();
  });

  it("a failed Songs read shows the error state with Try again", async () => {
    mockParams = { tab: "songs" };
    mockLib.mockRejectedValueOnce(new Error("boom")).mockResolvedValue({ view: "songs", items: [song("a")], next_cursor: null, total: 1, truncated: false });
    renderScreen();
    expect(await screen.findByTestId("music-songs-error")).toBeTruthy();
    expect(screen.queryByText("No songs found")).toBeNull();
    fireEvent.press(screen.getByTestId("music-songs-error-retry"));
    expect(await screen.findByTestId("music-song-a")).toBeTruthy();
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

describe("Music intro", () => {
  const { useUploadStore } = jest.requireActual("@/upload/store");
  const emptyHome = () => mockHome.mockResolvedValue({ recent: [], counts: { songs: 0, favourites: 0, recently_added: 0, most_played: 0, missing_tags: 0 } });
  const toLastSlide = () => {
    fireEvent.press(screen.getByTestId("music-intro-next"));
    fireEvent.press(screen.getByTestId("music-intro-next"));
  };

  it("first visit opens the three-slide intro instead of the tabs", async () => {
    mockSeen = false;
    renderScreen();
    expect(await screen.findByTestId("music-intro")).toBeTruthy();
    expect(screen.queryByTestId("music-listen")).toBeNull();
    for (const s of ["library", "tags", "anywhere"]) expect(screen.getByTestId(`music-intro-slide-${s}`)).toBeTruthy();
    expect(screen.getByText("All your music in one place")).toBeTruthy();
    expect(screen.getByText(/Already have songs in Files\? They show up here on their own\./)).toBeTruthy();
    expect(screen.getByTestId("music-intro-formats").props.children).toBe("Supported formats: MP3, M4A, AAC, FLAC, WAV, OGG, Opus, AIFF, WMA, MKA");
    // Next on the first slides; Listen now and Add songs only on the last.
    expect(screen.queryByTestId("music-intro-listen")).toBeNull();
    toLastSlide();
    expect(screen.getByTestId("music-intro-listen")).toBeTruthy();
    expect(screen.getByTestId("music-intro-add-songs")).toBeTruthy();
  });

  it("shows on first visit even when the library has songs", async () => {
    mockSeen = false;
    renderScreen();
    expect(await screen.findByTestId("music-intro")).toBeTruthy();
  });

  it("Listen now marks it seen and opens Listen now", async () => {
    mockSeen = false;
    renderScreen();
    await screen.findByTestId("music-intro");
    toLastSlide();
    fireEvent.press(screen.getByTestId("music-intro-listen"));
    expect(mockMarkSeen).toHaveBeenCalledWith("w1");
    expect(await screen.findByTestId("music-listen")).toBeTruthy();
    expect(screen.queryByTestId("music-intro")).toBeNull();
  });

  it("Skip counts as seen too; the close button leaves without counting", async () => {
    mockSeen = false;
    renderScreen();
    await screen.findByTestId("music-intro");
    fireEvent.press(screen.getByTestId("music-intro-close"));
    expect(mockBack).toHaveBeenCalled();
    expect(mockMarkSeen).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("music-intro-skip"));
    expect(mockMarkSeen).toHaveBeenCalledWith("w1");
  });

  it("once seen, an empty library shows the compact empty state, and Get started reopens the intro", async () => {
    emptyHome();
    renderScreen();
    expect(await screen.findByTestId("music-empty-library")).toBeTruthy();
    expect(screen.queryByText("Nothing played yet")).toBeNull();
    fireEvent.press(screen.getByTestId("music-get-started"));
    expect(await screen.findByTestId("music-intro")).toBeTruthy();
  });

  it.each(["playlists", "albums", "artists", "songs"])("%s tab with an empty library points back to the intro", async (tab) => {
    emptyHome();
    mockParams = { tab };
    renderScreen();
    expect(await screen.findByTestId("music-empty-library")).toBeTruthy();
  });

  it("hides Add songs without upload permission", async () => {
    mockSeen = false;
    mockPerms = { access_music: true, upload_files: false };
    renderScreen();
    await screen.findByTestId("music-intro");
    toLastSlide();
    expect(screen.queryByTestId("music-intro-add-songs")).toBeNull();
    expect(screen.getByTestId("music-intro-listen")).toBeTruthy();
  });

  it("Add songs picks audio into the Music folder, then re-reads the library", async () => {
    mockSeen = false;
    emptyHome();
    const song = { id: "d1", uri: "file:///a.mp3", name: "a.mp3", size: 10, mime: "audio/mpeg" };
    const notSong = { id: "d2", uri: "file:///b.txt", name: "b.txt", size: 10, mime: "text/plain" };
    mockPickDocuments.mockResolvedValue([song, notSong]);
    // The upload queue holds the picked song while it uploads (startFromPicker itself is mocked here).
    useUploadStore.setState({ items: [{ id: "d1", status: "uploading" }] });
    renderScreen();
    await screen.findByTestId("music-intro");
    toLastSlide();
    await act(async () => { fireEvent.press(screen.getByTestId("music-intro-add-songs")); });
    expect(mockPickDocuments).toHaveBeenCalledWith(["audio/*"]);
    expect(mockApiRequest).toHaveBeenCalledWith("/api/folders", { method: "POST", body: { workspace_id: "w1", parent_id: null, name: "Music" } });
    expect(mockStartFromPicker).toHaveBeenCalledTimes(1);
    const args = mockStartFromPicker.mock.calls[0][0];
    expect(args.workspaceId).toBe("w1");
    expect(args.folderId).toBe("fold_music");
    expect((await args.picker()).map((d: { name: string }) => d.name)).toEqual(["a.mp3"]);
    expect(screen.getByTestId("music-intro-status")).toBeTruthy();
    const before = mockHome.mock.calls.length;
    // The song lands: the library is read again and the page says it is reading the songs.
    await act(async () => { useUploadStore.setState({ items: [{ id: "d1", status: "done", fileId: "f1" }] }); });
    await waitFor(() => expect(mockHome.mock.calls.length).toBeGreaterThan(before));
    expect(screen.getByText("We’re reading your songs…")).toBeTruthy();
  });

  it("hides every picture from screen readers", async () => {
    mockSeen = false;
    renderScreen();
    await screen.findByTestId("music-intro");
    for (const id of ["music-intro-art-library", "music-intro-art-tags", "music-intro-art-anywhere"]) {
      const art = screen.getByTestId(id, { includeHiddenElements: true });
      expect(art.props.accessibilityElementsHidden).toBe(true);
      expect(art.props.importantForAccessibility).toBe("no-hide-descendants");
    }
  });
});
