import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TripBody } from "./TripBody";
import { getAlbumPlaces } from "@/album/api";
import type { AlbumBodyProps } from "./types";

// The map is hidden from screen readers (the numbered sections say the same), so its queries include hidden elements.
const HIDDEN = { includeHiddenElements: true };
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }) }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), getAlbumPlaces: jest.fn() }));
jest.mock("@/map/api", () => ({ ...jest.requireActual("@/map/api"), hasBasemap: jest.fn(async () => false) }));
jest.mock("@/files/FileThumb", () => ({ FileThumb: () => null }));
const mockSetViewerList = jest.fn();
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: (sel: (s: { setViewerList: typeof mockSetViewerList }) => unknown) => sel({ setViewerList: mockSetViewerList }),
}));

const mockPlaces = getAlbumPlaces as jest.Mock;

const photo = (id: string) => ({
  id, name: `${id}.jpg`, size_bytes: 1, mime_type: "image/jpeg", extension: "jpg", created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: 1718445600,
});
const section = (key: string, name: string, lat: number | undefined, lng: number | undefined, from: string, to: string, ids: string[]) => ({
  key, name, country_code: "TR", country: "Türkiye", from_day: from, to_day: to, count: ids.length, items: ids.map(photo),
  ...(lat === undefined ? {} : { latitude: lat }), ...(lng === undefined ? {} : { longitude: lng }),
});
const album = { id: "alb_1", created_by: "u1", title: "Aegean road trip", description: null, cover_file_id: null, home_folder_id: "d1", sort_mode: "taken_desc", layout: "trip", created_at: 1, updated_at: 1 };

function renderBody(over: Partial<AlbumBodyProps> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  const props: AlbumBodyProps = {
    wsId: "w1", albumId: "alb_1", album, canEdit: true, selecting: false, selected: new Set(), onToggle: jest.fn(), onLoadedFiles: jest.fn(),
    empty: <></>, ...over,
  };
  render(<QueryClientProvider client={qc}><TripBody {...props} /></QueryClientProvider>);
  return props;
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});
beforeEach(() => jest.clearAllMocks());

const ROUTE = {
  sections: [
    section("antalya", "Antalya", 36.89, 30.71, "2024-08-03", "2024-08-04", ["a1", "a2", "a3", "a4"]),
    section("fethiye", "Fethiye", 36.62, 29.12, "2024-08-05", "2024-08-07", ["f1"]),
    section("bodrum", "Bodrum", 37.04, 27.43, "2024-08-08", "2024-08-09", ["b1", "b2"]),
  ],
  noLocation: [photo("n1")],
  truncated: false,
};

describe("TripBody", () => {
  it("draws the route through the stops in order, numbers each place the same, and puts No location last", async () => {
    mockPlaces.mockResolvedValue(ROUTE);
    const props = renderBody();
    expect(await screen.findByTestId("trip-map", HIDDEN)).toBeTruthy();
    expect(mockPlaces).toHaveBeenCalledWith("w1", "alb_1");

    const line = screen.getByTestId("map-source-trip-route", HIDDEN).props.data as GeoJSON.Feature<GeoJSON.LineString>;
    expect(line.geometry.coordinates).toEqual([[30.71, 36.89], [29.12, 36.62], [27.43, 37.04]]);
    const stops = screen.getByTestId("map-source-trip-stops", HIDDEN).props.data as GeoJSON.FeatureCollection<GeoJSON.Point, { n: string; name: string }>;
    expect(stops.features.map((f) => [f.properties.n, f.properties.name])).toEqual([["1", "Antalya"], ["2", "Fethiye"], ["3", "Bodrum"]]);
    // The map never takes a pan from the list it sits in.
    expect(screen.getByTestId("map-native", HIDDEN).props.dragPan).toBe(false);

    const headers = screen.getAllByTestId(/^trip-section-/).map((h) => h.props.testID);
    expect(headers).toEqual(["trip-section-place-0", "trip-section-place-1", "trip-section-place-2", "trip-section-no-location"]);
    expect(within(screen.getByTestId("trip-section-place-0")).getByText("1")).toBeTruthy();
    expect(within(screen.getByTestId("trip-section-place-0")).getByText("Antalya")).toBeTruthy();
    expect(within(screen.getByTestId("trip-section-place-2")).getByText("3")).toBeTruthy();
    expect(within(screen.getByTestId("trip-section-no-location")).getByText("No location")).toBeTruthy();
    expect(within(screen.getByTestId("trip-section-no-location")).queryByTestId("trip-stop-number")).toBeNull();

    // Badge and summary: kind, the days, how many.
    expect(screen.getByTestId("trip-badge")).toBeTruthy();
    expect(screen.getByText("Trip")).toBeTruthy();
    expect((screen.getByTestId("trip-summary").props.children as string).replace(/\s/g, " ")).toBe("Jun 2024 · 8 items · 3 places");

    // Every photo is shown, places in route order, then no location; the screen gets them all for remove.
    await waitFor(() => expect(props.onLoadedFiles).toHaveBeenLastCalledWith(expect.any(Array)));
    const loaded = (props.onLoadedFiles as jest.Mock).mock.calls.at(-1)[0] as { id: string }[];
    expect(loaded.map((f) => f.id)).toEqual(["a1", "a2", "a3", "a4", "f1", "b1", "b2", "n1"]);
    for (const id of ["a1", "f1", "b2", "n1"]) expect(screen.getByTestId(`photo-${id}`)).toBeTruthy();
  });

  it("with no geotagged photo there is no map and every photo sits under No location", async () => {
    mockPlaces.mockResolvedValue({ sections: [], noLocation: [photo("n1"), photo("n2")], truncated: false });
    renderBody();
    expect(await screen.findByTestId("trip-section-no-location")).toBeTruthy();
    expect(screen.queryByTestId("trip-map", HIDDEN)).toBeNull();
    expect(screen.queryByTestId("map-native", HIDDEN)).toBeNull();
    expect(screen.getByTestId("photo-n1")).toBeTruthy();
    expect(screen.getByTestId("photo-n2")).toBeTruthy();
    expect(screen.queryByTestId("trip-stop-number")).toBeNull();
    // Still the album's dates, and no "0 places".
    expect(screen.getByTestId("trip-summary").props.children).toBe("Jun 2024 · 2 items");
  });

  it("the unnamed place is a section but not counted as a place", async () => {
    mockPlaces.mockResolvedValue({
      sections: [section("antalya", "Antalya", 36.89, 30.71, "2024-08-03", "2024-08-04", ["a1"]), section("unknown", "Unnamed place", 1, 1, "2024-08-05", "2024-08-05", ["u1"])],
      noLocation: [], truncated: false,
    });
    renderBody();
    expect(await screen.findByTestId("trip-section-place-1")).toBeTruthy();
    expect(screen.getByTestId("trip-summary").props.children).toBe("Jun 2024 · 2 items · 1 place");
  });

  it("places from an older server with no coordinates show without a map or numbers, nothing dropped", async () => {
    mockPlaces.mockResolvedValue({
      sections: [section("kas", "Kaş", undefined, undefined, "2024-07-12", "2024-07-15", ["k1"])],
      noLocation: [photo("n1")],
      truncated: false,
    });
    renderBody();
    expect(await screen.findByTestId("trip-section-place-0")).toBeTruthy();
    expect(screen.queryByTestId("trip-map", HIDDEN)).toBeNull();
    expect(screen.queryByTestId("trip-stop-number")).toBeNull();
    expect(screen.getByText("Kaş")).toBeTruthy();
    expect(screen.getByTestId("photo-k1")).toBeTruthy();
    expect(screen.getByTestId("photo-n1")).toBeTruthy();
  });

  it("a tap opens the viewer over the whole trip; while selecting it toggles instead", async () => {
    mockPlaces.mockResolvedValue(ROUTE);
    renderBody();
    fireEvent.press(await screen.findByTestId("photo-f1"));
    expect(mockSetViewerList).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: "n1" })]), "Aegean road trip");
    expect(mockPush).toHaveBeenCalledWith("/file/f1");
  });

  it("while selecting a tap toggles the photo", async () => {
    mockPlaces.mockResolvedValue(ROUTE);
    const props = renderBody({ selecting: true, selected: new Set(["a1"]) });
    fireEvent.press(await screen.findByTestId("photo-b1"));
    expect(props.onToggle).toHaveBeenCalledWith("b1");
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByTestId("photo-a1").props.accessibilityState).toEqual({ selected: true });
  });

  it("an empty album shows the empty state", async () => {
    mockPlaces.mockResolvedValue({ sections: [], noLocation: [], truncated: false });
    const { Text } = jest.requireActual("react-native");
    renderBody({ empty: <Text testID="empty">empty</Text> });
    expect(await screen.findByTestId("empty")).toBeTruthy();
  });

  it("says when only the newest photos were placed", async () => {
    mockPlaces.mockResolvedValue({ ...ROUTE, truncated: true });
    renderBody();
    expect(await screen.findByTestId("trip-truncated")).toBeTruthy();
  });
});
