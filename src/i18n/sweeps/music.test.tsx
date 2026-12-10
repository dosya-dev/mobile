/**
 * Music screens in a chosen language: Music home (Listen now and the
 * Playlists tab) and a playlist page, in German and Arabic. Every visible
 * text and accessibility label must be translated.
 */
import { act } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import MusicScreen from "../../../app/music/index";
import ListScreen from "../../../app/music/lists/[id]";
import { getLibrary, getMusicHome, getMusicList, listItems, listMusic } from "@/music/api";
import { useMusicListPinStore } from "@/music/offline";
import { useOfflineStore } from "@/offline/offlineStore";
import { collectTexts, leftoverEnglish, renderInLocale } from "../../../test-utils/i18n-sweep";
import type { Locale } from "../locales";

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@/music/useMusicEnabled", () => ({ useMusicState: () => "on", useMusicEnabled: () => true, useMusicWorkspace: () => "w1" }));
jest.mock("@/music/api", () => ({
  ...jest.requireActual("@/music/api"),
  listMusic: jest.fn(), getLibrary: jest.fn(), getMusicHome: jest.fn(), getMusicList: jest.fn(), listItems: jest.fn(),
}));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1", name: "Acme" }] }) }));
jest.mock("@/player/controller", () => ({ playMusicQueue: jest.fn(), toggleShuffle: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/music/offline", () => {
  const actual = jest.requireActual("@/music/offline");
  return { ...actual, useMusicListPins: () => actual.useMusicListPinStore((st: { byList: Record<string, string[]> }) => st.byList) };
});
jest.mock("@/workspace/usePermissions", () => ({ usePermissions: () => ({ can: () => true, rootFolderId: null }) }));
let mockIntroSeen = true;
jest.mock("@/music/introSeen", () => ({ hasSeenMusicIntro: () => Promise.resolve(mockIntroSeen), markMusicIntroSeen: () => Promise.resolve() }));

const list = (id: string, title: string, n: number) => ({
  id, kind: "playlist", title, song_count: n, duration_ms: 600_000, cover_file_ids: [], is_shared: false, access: "owner", artist: null,
});
const item = (id: string, position: number) => ({ file_id: id, position, added_by: "u", added_at: 1, name: `${id}.mp3`, size_bytes: 1, extension: "mp3", meta: { title: `Song ${id}`, artist: "Ann" } });

function withQuery(ui: ReactElement): ReactElement {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockIntroSeen = true;
  (listMusic as jest.Mock).mockResolvedValue([list("p1", "Road trip", 12), list("p2", "Solo", 1)]);
  (getMusicHome as jest.Mock).mockResolvedValue({
    recent: [{ kind: "list", list: list("p1", "Road trip", 3) }],
    counts: { songs: 2, favourites: 1, recently_added: 1, most_played: 1, missing_tags: 0 },
  });
  (getLibrary as jest.Mock).mockResolvedValue({ view: "songs", items: [], next_cursor: null, total: 0, truncated: false });
  (getMusicList as jest.Mock).mockResolvedValue({
    list: { ...list("L1", "Road trip", 3), description: null, artist: "Ann", genre: "Pop", release_date: "2020-05-01", cover_file_id: null },
    members: [],
    home_folder: null,
  });
  (listItems as jest.Mock).mockResolvedValue({ items: [item("a", 0), item("b", 1), item("c", 2)], hiddenCount: 1 });
  useMusicListPinStore.setState({ byList: {} });
  useOfflineStore.setState({ savedFileIds: new Set() });
});
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });

describe.each<Locale>(["de", "ar"])("Music in %s", (locale) => {
  it("the Music intro (all three slides) has no leftover English", async () => {
    mockIntroSeen = false;
    const view = await renderInLocale(withQuery(<MusicScreen />), locale);
    await view.findByTestId("music-intro");
    expect(leftoverEnglish(collectTexts(), locale)).toEqual([]);
  });

  it("the compact empty state of an empty library has no leftover English", async () => {
    (getMusicHome as jest.Mock).mockResolvedValue({ recent: [], counts: { songs: 0, favourites: 0, recently_added: 0, most_played: 0, missing_tags: 0 } });
    const view = await renderInLocale(withQuery(<MusicScreen />), locale);
    await view.findByTestId("music-empty-library");
    expect(leftoverEnglish(collectTexts(), locale)).toEqual([]);
  });

  it("Music home (Listen now) has no leftover English", async () => {
    const view = await renderInLocale(withQuery(<MusicScreen />), locale);
    await view.findByText("Road trip");
    expect(leftoverEnglish(collectTexts(), locale)).toEqual([]);
  });

  it("Music home (Playlists tab) has no leftover English", async () => {
    mockParams = { tab: "playlists" };
    const view = await renderInLocale(withQuery(<MusicScreen />), locale);
    await view.findByText("Road trip");
    expect(leftoverEnglish(collectTexts(), locale)).toEqual([]);
  });

  it("a playlist page has no leftover English", async () => {
    mockParams = { id: "L1" };
    const view = await renderInLocale(withQuery(<ListScreen />), locale);
    await view.findByText("Song a");
    expect(leftoverEnglish(collectTexts(), locale)).toEqual([]);
  });
});
