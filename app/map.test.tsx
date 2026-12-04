import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MapScreen from "./map";
import { getMapPins, hasBasemap } from "@/map/api";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  // The header's right slot is drawn inline so its list toggle can be pressed.
  Stack: { Screen: ({ options }: { options?: { headerRight?: () => import("react").ReactNode } }) => (options?.headerRight ? options.headerRight() : null) },
  useRouter: () => ({ push: mockPush }),
}));
jest.mock("@/map/api", () => ({ getMapPins: jest.fn(), hasBasemap: jest.fn() }));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1" }] }) }));
// The phone's geocoder (src/map/places.ts). Off by default, as in a build
// without it: the list groups by day.
const mockGeocoderAvailable = jest.fn(() => false);
const mockResolvePlaces = jest.fn();
jest.mock("@/map/places", () => ({
  ...jest.requireActual("@/map/placeKey"),
  geocoderAvailable: () => mockGeocoderAvailable(),
  resolvePlaces: (...a: unknown[]) => mockResolvePlaces(...a),
}));
const mockPins = getMapPins as jest.MockedFunction<typeof getMapPins>;
const mockBasemap = hasBasemap as jest.MockedFunction<typeof hasBasemap>;

const pin = (id: string, lat = 1, lon = 2) => ({
  kind: "file" as const, id, name: `${id}.jpg`, latitude: lat, longitude: lon, source: "exif" as const,
});
const folderPin = (id: string) => ({
  kind: "folder" as const, id, name: id, latitude: 5, longitude: 6, source: "ip" as const,
});

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0}, mutations: { gcTime: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <MapScreen />
    </QueryClientProvider>,
  );
}

const style = () => screen.getByTestId("map-native").props.mapStyle as { sources: Record<string, unknown> };
const press = (properties: Record<string, unknown>) =>
  fireEvent(screen.getByTestId("map-source-pins"), "onPress", {
    nativeEvent: { features: [{ type: "Feature", properties, geometry: { type: "Point", coordinates: [2, 1] } }] },
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockPins.mockResolvedValue({ pins: [pin("f1"), pin("f2", 3, 4)], counts: { gps: 2, approximate: 0, pending: 0 } });
  mockBasemap.mockResolvedValue(true);
});

describe("map screen", () => {
  it("counts what it located", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-count")).toBeTruthy());
    expect(screen.getByText("2 located")).toBeTruthy();
  });

  it("says there is nothing geotagged rather than showing a blank world", async () => {
    mockPins.mockResolvedValue({ pins: [], counts: { gps: 0, approximate: 0, pending: 0 } });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-empty")).toBeTruthy());
  });

  it("distinguishes a failed load from having no photos", async () => {
    mockPins.mockRejectedValue(new Error("offline"));
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-error")).toBeTruthy());
    expect(screen.queryByTestId("map-empty")).toBeNull();
    expect(screen.getByTestId("map-retry")).toBeTruthy();
  });

  it("draws the basemap once the probe says there is one", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-native")).toBeTruthy());
    expect(Object.keys(style().sources)).toContain("protomaps");
  });

  it("still draws when the basemap is missing, rather than refusing to load", async () => {
    // A workspace whose basemap was never provisioned still has photos to place.
    mockBasemap.mockResolvedValue(false);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-native")).toBeTruthy());
    expect(Object.keys(style().sources)).not.toContain("protomaps");
  });

  it("opens the file a tapped pin belongs to", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-source-pins")).toBeTruthy());
    press({ id: "f1", kind: "file" });
    expect(mockPush).toHaveBeenCalledWith("/file/f1");
  });

  it("opens a folder pin as a folder, not as a file with no bytes", async () => {
    mockPins.mockResolvedValue({ pins: [folderPin("d1")], counts: { gps: 0, approximate: 1, pending: 0 } });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-source-pins")).toBeTruthy());
    press({ id: "d1", kind: "folder" });
    expect(mockPush).toHaveBeenCalledWith("/folder/d1");
  });

  it("retries a failed load", async () => {
    mockPins.mockRejectedValueOnce(new Error("offline"));
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-retry")).toBeTruthy());
    mockPins.mockResolvedValue({ pins: [pin("f9")], counts: { gps: 1, approximate: 0, pending: 0 } });
    fireEvent.press(screen.getByTestId("map-retry"));
    await waitFor(() => expect(screen.getByTestId("map-count")).toBeTruthy());
  });

  it("labels the map with how many places it shows", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText("Map of 2 photo locations")).toBeTruthy());
  });

  it("switches to a list grouped by day whose rows open their file", async () => {
    mockPins.mockImplementation(async (_ws, _f, opts) =>
      opts?.full
        ? { pins: [{ ...pin("f1"), captured_at: "2026-07-14T09:00:00" }, { ...pin("f2"), captured_at: null }], counts: { gps: 2, approximate: 0, pending: 0 } }
        : { pins: [pin("f1"), pin("f2", 3, 4)], counts: { gps: 2, approximate: 0, pending: 0 } },
    );
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("map-count")).toBeTruthy());
    fireEvent.press(screen.getByRole("button", { name: "Show as list" }));
    await waitFor(() => expect(screen.getByTestId("map-list")).toBeTruthy());
    expect(mockPins).toHaveBeenLastCalledWith("w1", undefined, { full: true });
    expect(screen.getByRole("header", { name: "No date" })).toBeTruthy();
    fireEvent.press(screen.getByTestId("map-list-item-f1"));
    expect(mockPush).toHaveBeenCalledWith("/file/f1");
    expect(screen.getByRole("button", { name: "Show map" })).toBeTruthy();
  });

  describe("list grouped by place", () => {
    const fullPins = {
      pins: [
        { ...pin("paris1", 48.856, 2.352), captured_at: "2026-07-14T09:00:00" },
        { ...pin("home1", 40.712, -74.006), captured_at: "2026-07-01T09:00:00" },
        { ...pin("sea1", 10, 10), captured_at: "2026-01-01T09:00:00" },
      ],
      counts: { gps: 3, approximate: 0, pending: 0 },
    };
    beforeEach(() => {
      mockPins.mockImplementation(async (_ws, _f, opts) =>
        opts?.full ? fullPins : { pins: [pin("f1")], counts: { gps: 1, approximate: 0, pending: 0 } },
      );
      mockGeocoderAvailable.mockReturnValue(true);
    });
    afterEach(() => mockGeocoderAvailable.mockReturnValue(false));

    async function openList() {
      renderScreen();
      await waitFor(() => expect(screen.getByTestId("map-count")).toBeTruthy());
      fireEvent.press(screen.getByRole("button", { name: "Show as list" }));
      await waitFor(() => expect(screen.getByTestId("map-list")).toBeTruthy());
    }

    it("names the sections after cities, with the country only abroad", async () => {
      mockResolvePlaces.mockResolvedValue(
        new Map([
          ["48.86,2.35", { city: "Paris", region: null, country: "France", isoCountryCode: "FR" }],
          ["40.71,-74.01", { city: "New York", region: "NY", country: "United States", isoCountryCode: "US" }],
          ["10.00,10.00", null],
        ]),
      );
      await openList();
      // The phone's region is US (jest-setup's expo-localization mock).
      await waitFor(() => expect(screen.getByRole("header", { name: "Paris, France" })).toBeTruthy());
      expect(screen.getByRole("header", { name: "New York" })).toBeTruthy();
      expect(screen.getByRole("header", { name: "Other places" })).toBeTruthy();
      // Only the rows' grid cells are looked up, in the app's language, once the list is open.
      expect(mockResolvePlaces).toHaveBeenCalledWith(["48.86,2.35", "40.71,-74.01", "10.00,10.00"], "en");
    });

    it("keeps the days when the geocoder cannot answer (offline)", async () => {
      mockResolvePlaces.mockResolvedValue(null);
      await openList();
      await waitFor(() => expect(mockResolvePlaces).toHaveBeenCalled());
      expect(screen.getByRole("header", { name: "July 14, 2026" })).toBeTruthy();
      expect(screen.queryByRole("header", { name: "Other places" })).toBeNull();
    });

    it("does not look anything up until the list is opened", async () => {
      renderScreen();
      await waitFor(() => expect(screen.getByTestId("map-count")).toBeTruthy());
      expect(mockResolvePlaces).not.toHaveBeenCalled();
    });
  });
});
