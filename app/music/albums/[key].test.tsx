import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TagAlbumScreen from "./[key]";
import { getLibrary } from "@/music/api";
import { playMusicQueue } from "@/player/controller";

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ key: "k1" }),
}));
jest.mock("@/music/useMusicEnabled", () => ({ useMusicState: () => "on", useMusicWorkspace: () => "w1" }));
jest.mock("@/music/api", () => ({ ...jest.requireActual("@/music/api"), getLibrary: jest.fn() }));
jest.mock("@/player/controller", () => ({ playMusicQueue: jest.fn() }));

const song = (id: string) => ({ file_id: id, name: `${id}.mp3`, folder_id: null, extension: "mp3", size_bytes: 1, created_at: 1, title: `Song ${id}`, artist: "Ann", album: "Blue" });
const mockLib = getLibrary as jest.Mock;

afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><TagAlbumScreen /></QueryClientProvider>);
}

describe("Tag album page", () => {
  it("lists the album's songs and plays from the tapped one", async () => {
    mockLib.mockResolvedValue({ view: "songs", items: [song("a"), song("b")], next_cursor: null, total: 2, truncated: false });
    renderIt();
    fireEvent.press(await screen.findByTestId("music-song-b"));
    expect(mockLib).toHaveBeenCalledWith("w1", expect.objectContaining({ view: "songs", album: "k1" }));
    expect(mockPlay()).toHaveBeenCalledWith(expect.any(Array), "b", "Blue");
  });

  it("says so when the album has no songs", async () => {
    mockLib.mockResolvedValue({ view: "songs", items: [], next_cursor: null, total: 0, truncated: false });
    renderIt();
    expect(await screen.findByText("We couldn’t find this album")).toBeTruthy();
  });
});
function mockPlay() { return playMusicQueue as jest.Mock; }
