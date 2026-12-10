import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AlbumScreen from "./index";
import { listLibrary } from "@/library/api";
import { createAlbum, getMemories, listAlbums, listPlaceTrips } from "@/album/api";
import { albumOnboardedKey, resetAlbumPeopleStepLaunch } from "@/album/onboardingState";
import type { AlbumPeopleStep } from "@/album/useAlbumPeopleStep";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockStore.delete(k); }),
}));

let mockState: "loading" | "on" | "off" = "on";
let mockSearchOn = false;
let mockMemoriesOn = false;
jest.mock("@/album/useAlbumEnabled", () => ({
  useAlbumState: () => mockState,
  useAlbumSearchEnabled: () => mockSearchOn,
  useAlbumMemoriesEnabled: () => mockMemoriesOn,
  useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }),
  useAlbumEnabled: () => mockState === "on",
}));
jest.mock("@/library/api", () => ({ ...jest.requireActual("@/library/api"), listLibrary: jest.fn() }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), listAlbums: jest.fn(), listPlaceTrips: jest.fn(), createAlbum: jest.fn(), getMemories: jest.fn() }));
jest.mock("@/auth/authStore", () => ({ ...jest.requireActual("@/auth/authStore"), getAccessToken: () => "tok" }));
const mockCan = { create_folders: true };
jest.mock("@/workspace/usePermissions", () => ({
  usePermissions: () => ({ can: (p: string) => (mockCan as Record<string, boolean>)[p] ?? false }),
}));
const mockFileThumb = jest.fn((_p: unknown) => null);
jest.mock("@/files/FileThumb", () => ({ FileThumb: (p: unknown) => mockFileThumb(p) }));

let mockPeople: AlbumPeopleStep | null = { mode: "none" };
jest.mock("@/album/useAlbumPeopleStep", () => ({ useAlbumPeopleStep: () => mockPeople }));

const mockList = listLibrary as jest.Mock;
const mockAlbums = listAlbums as jest.Mock;
const mockTrips = listPlaceTrips as jest.Mock;
const mockCreateAlbum = createAlbum as jest.Mock;
const mockGetMemories = getMemories as jest.Mock;

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><AlbumScreen /></QueryClientProvider>);
}

// Let in-flight query updates land inside act before the test ends (no stray act() warnings).
afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockState = "on";
  mockSearchOn = false;
  mockMemoriesOn = false;
  mockGetMemories.mockResolvedValue({ memories_off: false, cards: [] });
  mockCan.create_folders = true;
  mockStore.clear();
  mockStore.set(albumOnboardedKey("w1"), "1");
  mockPeople = { mode: "none" };
  resetAlbumPeopleStepLaunch();
  mockList.mockResolvedValue({ months: [], next_cursor: null, total: 0, counts: {} });
  mockAlbums.mockResolvedValue([]);
  mockTrips.mockResolvedValue({ trips: [], truncated: false });
});

describe("Album screen", () => {
  it("opens on Photos, which asks the library for photos without archived ones", async () => {
    renderScreen();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(mockList.mock.calls[0][0]).toMatchObject({ workspaceId: "w1", kind: "media", scope: { archived: "exclude" } });
    expect(screen.getByTestId("album-tab-photos").props.accessibilityState).toMatchObject({ selected: true });
  });

  it("shows no search icon while search inside Album is off", async () => {
    renderScreen();
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(screen.queryByTestId("album-search-open")).toBeNull();
  });

  it("the search icon on Photos opens /album/search when search is on", async () => {
    mockSearchOn = true;
    renderScreen();
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    fireEvent.press(screen.getByTestId("album-search-open"));
    expect(mockPush).toHaveBeenCalledWith("/album/search");
  });

  const CARD = { key: "otd:2023-12-09", kind: "on_this_day", title_parts: { years_ago: 3, window: "day" }, from: 1, to: 2, count: 4, cover_file_id: "f1" };

  it("Memories off: no strip, no settings icon, no Memories request", async () => {
    mockGetMemories.mockResolvedValue({ memories_off: false, cards: [CARD] });
    renderScreen();
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    expect(screen.queryByTestId("album-memories-settings")).toBeNull();
    expect(mockGetMemories).not.toHaveBeenCalled();
  });

  it("Memories on: the strip shows the cards and a card opens its story", async () => {
    mockMemoriesOn = true;
    mockGetMemories.mockResolvedValue({ memories_off: false, cards: [CARD] });
    renderScreen();
    expect(await screen.findByTestId("memories-strip")).toBeTruthy();
    expect(screen.getByText("3 years ago")).toBeTruthy();
    fireEvent.press(screen.getByTestId("memory-card-otd:2023-12-09"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/memory/[key]", params: { key: "otd:2023-12-09" } });
  });

  it("Memories on with no cards: no strip, but the settings icon stays and opens the settings", async () => {
    mockMemoriesOn = true;
    renderScreen();
    await waitFor(() => expect(mockGetMemories).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    fireEvent.press(screen.getByTestId("album-memories-settings"));
    expect(mockPush).toHaveBeenCalledWith("/album/memories-settings");
  });

  it("Memories turned off by the person or a failed read: no strip, the icon stays", async () => {
    mockMemoriesOn = true;
    mockGetMemories.mockResolvedValue({ memories_off: true, cards: [CARD] });
    const { unmount } = renderScreen();
    await waitFor(() => expect(mockGetMemories).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    expect(screen.getByTestId("album-memories-settings")).toBeTruthy();
    unmount();
    mockGetMemories.mockRejectedValue(new Error("429"));
    renderScreen();
    await waitFor(() => expect(mockGetMemories).toHaveBeenCalledTimes(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    expect(screen.getByTestId("album-memories-settings")).toBeTruthy();
  });

  it("a chip adds its filter to the Photos request", async () => {
    renderScreen();
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    fireEvent.press(screen.getByTestId("album-chip-favourites"));
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ scope: { archived: "exclude", filter: "favourites" } })));
  });

  it("Archive asks for archived photos and videos only", async () => {
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-archive"));
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "media", scope: { archived: "only" } })));
    expect(await screen.findByTestId("album-archive-empty")).toBeTruthy();
  });

  it("People opens Personas", () => {
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-people"));
    expect(mockPush).toHaveBeenLastCalledWith("/personas");
  });

  const TRIP = {
    id: "1752300000-1752600000", from: 1752300000, to: 1752600000, from_day: "2025-07-12", to_day: "2025-07-15", count: 42,
    title_places: ["Kaş", "Kalkan"], extra_places: 2, cover_file_ids: ["f1", "f2", "f3", "f4"],
    places: [{ key: "kas", name: "Kaş", country_code: "TR", country: "Türkiye", count: 30 }],
  };

  it("Places says only the newest 20,000 are shown when the server truncated the trips", async () => {
    mockTrips.mockResolvedValue({ trips: [TRIP], truncated: true });
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-places"));
    expect(await screen.findByTestId("places-truncated")).toBeTruthy();
    expect(screen.getByText("Showing your newest 20,000 photos with a place.")).toBeTruthy();
  });

  it("Places has no truncation note when the list is whole", async () => {
    mockTrips.mockResolvedValue({ trips: [TRIP], truncated: false });
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-places"));
    await screen.findByTestId("place-card-1752300000-1752600000");
    expect(screen.queryByTestId("places-truncated")).toBeNull();
  });

  it("Places shows trip cards in the tab, never the map, and a card opens its trip", async () => {
    mockTrips.mockResolvedValue({ trips: [TRIP], truncated: false });
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-places"));
    expect(screen.getByTestId("album-tab-places").props.accessibilityState).toMatchObject({ selected: true });
    const card = await screen.findByTestId("place-card-1752300000-1752600000");
    expect(mockTrips).toHaveBeenCalledWith("w1");
    expect(screen.getByText("Kaş · Kalkan +2")).toBeTruthy();
    expect(screen.getAllByTestId(/^place-cover-/)).toHaveLength(4);
    expect(card.props.accessibilityLabel).toMatch(/^Kaş · Kalkan \+2, 42 items, /);
    expect(mockPush).not.toHaveBeenCalledWith("/map");
    fireEvent.press(card);
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/places/[id]", params: { id: "1752300000-1752600000" } });
  });

  it("Places says what will show up there while there are no trips", async () => {
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-places"));
    expect(await screen.findByTestId("places-empty")).toBeTruthy();
    expect(screen.getByText("No places yet")).toBeTruthy();
  });

  it("Albums lists the workspace's albums, or invites a first one", async () => {
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    expect(await screen.findByTestId("album-list-empty")).toBeTruthy();
    expect(mockAlbums).toHaveBeenCalledWith("w1");
  });

  it("a failed Albums read shows the error state, not the empty copy, and Try again re-reads", async () => {
    mockAlbums.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([]);
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    expect(await screen.findByTestId("album-list-error")).toBeTruthy();
    expect(screen.queryByTestId("album-list-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("album-list-error-retry"));
    expect(await screen.findByTestId("album-list-empty")).toBeTruthy();
  });

  it("a failed Places read shows the error state with Try again", async () => {
    mockTrips.mockRejectedValueOnce(new Error("boom"));
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-places"));
    expect(await screen.findByTestId("places-error")).toBeTruthy();
    expect(screen.queryByText("No places yet")).toBeNull();
    fireEvent.press(screen.getByTestId("places-error-retry"));
    expect(await screen.findByTestId("places-empty")).toBeTruthy();
  });

  it("Albums offers New album only to a role that may create folders", async () => {
    mockCan.create_folders = false;
    const view = renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    expect(await screen.findByTestId("album-list-empty")).toBeTruthy();
    expect(screen.queryByTestId("album-new-button")).toBeNull();
    view.unmount();

    mockCan.create_folders = true;
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    expect(await screen.findByTestId("album-new-button")).toBeTruthy();
  });

  it("New album opens the kind sheet, and Create sends the picked kind then opens the album", async () => {
    mockAlbums.mockResolvedValue([]);
    mockCreateAlbum.mockResolvedValue({ id: "alb_new", title: "Aegean", layout: "trip" });
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    fireEvent.press(await screen.findByTestId("album-new-button"));
    fireEvent.press(await screen.findByTestId("kind-trip"));
    fireEvent.changeText(screen.getByTestId("new-album-name"), "Aegean");
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/[id]", params: { id: "alb_new" } }));
    expect(mockCreateAlbum).toHaveBeenCalledWith("w1", expect.objectContaining({ title: "Aegean", layout: "trip" }));
  });

  it("an album card opens the album", async () => {
    mockAlbums.mockResolvedValue([
      { id: "alb_1", title: "Kaş 2024", description: null, access: "owner", created_by: "u1", owner_name: null, cover: null, count: 3, member_count: 0, is_shared: false, from: null, to: null, home_folder_id: "d1" },
    ]);
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    fireEvent.press(await screen.findByTestId("album-card-alb_1"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/[id]", params: { id: "alb_1" } });
  });

  it("an album card shows its kind badge, Gallery when the row has no layout, and still opens the grid", async () => {
    const base = { description: null, access: "owner", created_by: "u1", owner_name: null, cover: null, count: 3, member_count: 0, is_shared: false, from: null, to: null, home_folder_id: "d1" };
    mockAlbums.mockResolvedValue([
      { ...base, id: "alb_s", title: "Year", layout: "story" },
      { ...base, id: "alb_g", title: "Old" },
    ]);
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    expect((await screen.findByTestId("album-kind-alb_s")).props.children).toBe("Story");
    expect(screen.getByTestId("album-kind-alb_g").props.children).toBe("Gallery");
    fireEvent.press(screen.getByTestId("album-card-alb_s"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/[id]", params: { id: "alb_s" } });
  });

  it("kind chips show every kind with its count, keep zero counts, and a chip lists only that kind", async () => {
    const base = { description: null, access: "owner", created_by: "u1", owner_name: null, cover: null, count: 3, member_count: 0, is_shared: false, from: null, to: null, home_folder_id: "d1" };
    mockAlbums.mockResolvedValue([
      { ...base, id: "alb_t", title: "Aegean", layout: "trip" },
      { ...base, id: "alb_g1", title: "One", layout: "gallery" },
      { ...base, id: "alb_g2", title: "Old" },
    ]);
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    await screen.findByTestId("album-card-alb_t");
    const label = (k: string) => screen.getByTestId(`album-kind-chip-${k}`).props.accessibilityLabel;
    expect(label("all")).toBe("All 3");
    expect(label("gallery")).toBe("Galleries 2");
    expect(label("trip")).toBe("Trips 1");
    expect(label("story")).toBe("Stories 0");
    expect(label("board")).toBe("Boards 0");
    fireEvent.press(screen.getByTestId("album-kind-chip-trip"));
    expect(screen.getByTestId("album-card-alb_t")).toBeTruthy();
    expect(screen.queryByTestId("album-card-alb_g1")).toBeNull();
    expect(screen.queryByTestId("album-card-alb_g2")).toBeNull();
    expect(screen.getByTestId("album-kind-alb_t").props.children).toBe("Trip");
    fireEvent.press(screen.getByTestId("album-kind-chip-all"));
    expect(screen.getByTestId("album-card-alb_g1")).toBeTruthy();
  });

  it("a kind chip with no albums says so, and offers New album only to a role that may create", async () => {
    const base = { description: null, access: "owner", created_by: "u1", owner_name: null, cover: null, count: 3, member_count: 0, is_shared: false, from: null, to: null, home_folder_id: "d1" };
    mockAlbums.mockResolvedValue([{ ...base, id: "alb_t", title: "Aegean", layout: "trip" }]);
    const view = renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    await screen.findByTestId("album-card-alb_t");
    fireEvent.press(screen.getByTestId("album-kind-chip-board"));
    expect(screen.getByText("No boards yet")).toBeTruthy();
    expect(screen.queryByText("No albums yet")).toBeNull();
    expect(screen.getByTestId("album-new-button")).toBeTruthy();
    fireEvent.press(screen.getByTestId("album-kind-chip-all"));
    expect(screen.queryByText("No boards yet")).toBeNull();
    view.unmount();

    mockCan.create_folders = false;
    renderScreen();
    fireEvent.press(screen.getByTestId("album-tab-albums"));
    await screen.findByTestId("album-card-alb_t");
    fireEvent.press(screen.getByTestId("album-kind-chip-story"));
    expect(screen.getByText("No stories yet")).toBeTruthy();
    expect(screen.queryByTestId("album-new-button")).toBeNull();
  });

  it("shows the intro the first time Album opens in a workspace, and only then", async () => {
    mockStore.clear();
    const first = renderScreen();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/onboarding", params: { ws: "w1" } }));
    first.unmount();

    // The intro marks itself seen as it opens (onboarding.test.tsx); after that, never again.
    mockStore.set(albumOnboardedKey("w1"), "1");
    mockPush.mockClear();
    renderScreen();
    await act(async () => { await Promise.resolve(); });
    expect(mockPush).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/album/onboarding" }));
  });

  it("after the intro, opens the People step on its own once per launch while Personas needs setting up", async () => {
    const peopleOnly = { pathname: "/album/onboarding", params: { ws: "w1", only: "people" } };
    mockPeople = { mode: "setup", locked: false };
    const first = renderScreen();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(peopleOnly));
    expect(mockPush).not.toHaveBeenCalledWith({ pathname: "/album/onboarding", params: { ws: "w1" } });
    first.unmount();

    mockPush.mockClear();
    renderScreen();
    await act(async () => { await Promise.resolve(); });
    expect(mockPush).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/album/onboarding" }));

    // A new launch shows it again.
    resetAlbumPeopleStepLaunch();
    renderScreen();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(peopleOnly));
  });

  it("waits for the People mode, then opens the step on its own", async () => {
    mockPeople = null;
    const view = renderScreen();
    await act(async () => { await Promise.resolve(); });
    expect(mockPush).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/album/onboarding" }));
    mockPeople = { mode: "setup", locked: true };
    view.rerender(<QueryClientProvider client={new QueryClient()}><AlbumScreen /></QueryClientProvider>);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/onboarding", params: { ws: "w1", only: "people" } }));
  });

  it.each([
    ["ready with people", { mode: "faces", count: 3 } as AlbumPeopleStep],
    ["ready with nobody", { mode: "none" } as AlbumPeopleStep],
  ])("never opens the People step on its own when Personas is %s", async (_label, people) => {
    mockPeople = people;
    renderScreen();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(mockPush).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/album/onboarding" }));
  });

  it("the first visit opens the full intro only, not the People step on its own as well", async () => {
    mockStore.clear();
    mockPeople = null;
    const view = renderScreen();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/onboarding", params: { ws: "w1" } }));
    mockStore.set(albumOnboardedKey("w1"), "1"); // the intro marked itself seen
    mockPeople = { mode: "setup", locked: false };
    view.rerender(<QueryClientProvider client={new QueryClient()}><AlbumScreen /></QueryClientProvider>);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("says so when Album is not open in this workspace, and never shows the intro", async () => {
    mockState = "off";
    mockStore.clear();
    renderScreen();
    expect(screen.getByTestId("album-off")).toBeTruthy();
    expect(screen.getByText("Album is not available in this workspace.")).toBeTruthy();
    await act(async () => { await Promise.resolve(); });
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });
});
