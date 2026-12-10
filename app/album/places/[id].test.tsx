import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TripScreen from "./[id]";
import { getPlaceTrip } from "@/album/api";
import { ApiError } from "@/api/errors";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "1752300000-1752600000" }),
}));
jest.mock("@/album/useAlbumEnabled", () => ({ useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }) }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), getPlaceTrip: jest.fn() }));
jest.mock("@/map/api", () => ({ ...jest.requireActual("@/map/api"), hasBasemap: jest.fn(async () => false) }));
const mockFileThumb = jest.fn((_p: unknown) => null);
jest.mock("@/files/FileThumb", () => ({ FileThumb: (p: unknown) => mockFileThumb(p) }));
jest.mock("@/files/VideoPoster", () => ({ VideoPoster: () => null }));
const mockSetViewerList = jest.fn();
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: (sel: (s: { setViewerList: typeof mockSetViewerList }) => unknown) => sel({ setViewerList: mockSetViewerList }),
}));

const mockGet = getPlaceTrip as jest.Mock;
// The route map is hidden from screen readers (the numbered sections say the same).
const HIDDEN = { includeHiddenElements: true };

const item = (id: string, mime = "image/jpeg", extension = "jpg") => ({
  id, name: `${id}.${extension}`, size_bytes: 1, mime_type: mime, extension, created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: 1752300000,
});

const trip = {
  id: "1752300000-1752600000", from: 1752300000, to: 1752600000, from_day: "2025-07-12", to_day: "2025-07-15", count: 3,
  title_places: ["Kaş", "Kalkan"], extra_places: 0, cover_file_ids: ["p1"],
  places: [
    { key: "kas", name: "Kaş", country_code: "TR", country: "Türkiye", count: 2 },
    { key: "kalkan", name: "Kalkan", country_code: "TR", country: "Türkiye", count: 1 },
  ],
};
const sections = [
  { key: "kas", name: "Kaş", country_code: "TR", country: "Türkiye", from: 1752300000, to: 1752400000, from_day: "2025-07-12", to_day: "2025-07-13", count: 2, items: [item("p1"), item("v1", "video/mp4", "mp4")] },
  { key: "kalkan", name: "Kalkan", country_code: "TR", country: "Türkiye", from: 1752500000, to: 1752600000, from_day: "2025-07-14", to_day: "2025-07-15", count: 1, items: [item("p2")] },
];

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><TripScreen /></QueryClientProvider>);
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockResolvedValue({ trip, sections });
});

describe("Places trip screen", () => {
  it("shows each place as a section with its dates, then its photos and videos", async () => {
    renderScreen();
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith("w1", "1752300000-1752600000"));
    const headers = await screen.findAllByTestId(/^trip-section-/);
    expect(headers).toHaveLength(2);
    expect(screen.getByText(/^Kaş · /)).toBeTruthy();
    expect(screen.getByText(/^Kalkan · /)).toBeTruthy();
    expect(screen.getByTestId("photo-p1")).toBeTruthy();
    expect(screen.getByTestId("video-v1")).toBeTruthy();
    expect(screen.getByTestId("photo-p2")).toBeTruthy();
  });

  it("a tile opens the viewer paging through the whole trip", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("photo-p2"));
    expect(mockSetViewerList).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "p1" }), expect.objectContaining({ id: "v1" }), expect.objectContaining({ id: "p2" })],
      "Kaş · Kalkan",
    );
    expect(mockPush).toHaveBeenCalledWith(expect.stringContaining("p2"));
  });

  it("draws the route map on top and numbers each place when every place has a point", async () => {
    const located = [{ ...sections[0], latitude: 36.2, longitude: 29.64 }, { ...sections[1], latitude: 36.27, longitude: 29.41 }];
    mockGet.mockResolvedValue({ trip, sections: located });
    renderScreen();
    expect(await screen.findByTestId("trip-map", HIDDEN)).toBeTruthy();
    const line = screen.getByTestId("map-source-trip-route", HIDDEN).props.data as GeoJSON.Feature<GeoJSON.LineString>;
    expect(line.geometry.coordinates).toEqual([[29.64, 36.2], [29.41, 36.27]]);
    const stops = screen.getByTestId("map-source-trip-stops", HIDDEN).props.data as GeoJSON.FeatureCollection<GeoJSON.Point, { n: string; name: string }>;
    expect(stops.features.map((f) => [f.properties.n, f.properties.name])).toEqual([["1", "Kaş"], ["2", "Kalkan"]]);
    expect(within(screen.getByTestId("trip-section-kas")).getByText("1")).toBeTruthy();
    expect(within(screen.getByTestId("trip-section-kalkan")).getByText("2")).toBeTruthy();
  });

  it("has no route map or numbers when a place has no point", async () => {
    mockGet.mockResolvedValue({ trip, sections: [{ ...sections[0], latitude: 36.2, longitude: 29.64 }, sections[1]] });
    renderScreen();
    await screen.findAllByTestId(/^trip-section-/);
    expect(screen.queryByTestId("trip-map", HIDDEN)).toBeNull();
    expect(screen.queryByTestId("trip-stop-number")).toBeNull();
  });

  it("has no route map from an older server that sends no points", async () => {
    renderScreen();
    await screen.findAllByTestId(/^trip-section-/);
    expect(screen.queryByTestId("trip-map", HIDDEN)).toBeNull();
  });

  it("says the trip has changed when the server no longer knows it", async () => {
    mockGet.mockRejectedValue(new ApiError("not_found", 404));
    renderScreen();
    expect(await screen.findByTestId("trip-gone")).toBeTruthy();
  });

  it("shows Album as not available, not a changed trip, on 404 album_not_enabled", async () => {
    mockGet.mockRejectedValue(new ApiError("album_not_enabled", 404));
    renderScreen();
    expect(await screen.findByTestId("album-off")).toBeTruthy();
    expect(screen.getByText("Album is not available in this workspace.")).toBeTruthy();
    expect(screen.queryByTestId("trip-gone")).toBeNull();
  });
});
