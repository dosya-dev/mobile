import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ArtistScreen from "./[key]";
import { getLibrary } from "@/music/api";
import { playMusicQueue } from "@/player/controller";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => ({ key: "ann" }),
}));
jest.mock("@/music/useMusicEnabled", () => ({ useMusicState: () => "on", useMusicWorkspace: () => "w1" }));
jest.mock("@/music/api", () => ({ ...jest.requireActual("@/music/api"), getLibrary: jest.fn() }));
jest.mock("@/player/controller", () => ({ playMusicQueue: jest.fn() }));

const song = (id: string) => ({ file_id: id, name: `${id}.mp3`, folder_id: null, extension: "mp3", size_bytes: 1, created_at: 1, title: `Song ${id}`, artist: "Ann" });
const mockLib = getLibrary as jest.Mock;
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });

describe("Artist page", () => {
  it("shows the artist's albums and songs, and plays from the tapped song", async () => {
    mockLib.mockImplementation(async (_ws: string, p: { view: string }) =>
      p.view === "albums"
        ? { view: "albums", items: [{ key: "k1", album: "Blue", artist: "Ann", year: 2020, song_count: 2, duration_ms: 1, cover_file_id: "c" }], next_cursor: null, total: 1, truncated: false }
        : { view: "songs", items: [song("a"), song("b")], next_cursor: null, total: 2, truncated: false });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
    render(<QueryClientProvider client={qc}><ArtistScreen /></QueryClientProvider>);
    expect(await screen.findByTestId("music-tag-album-k1")).toBeTruthy();
    fireEvent.press(await screen.findByTestId("music-song-b"));
    expect(playMusicQueue).toHaveBeenCalledWith(expect.any(Array), "b", "Ann");
    expect(mockLib).toHaveBeenCalledWith("w1", expect.objectContaining({ view: "songs", artist: "ann" }));
  });
});
