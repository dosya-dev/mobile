import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MapScreen from "./map";
import { getMapPins, hasBasemap } from "@/map/api";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush }),
}));
jest.mock("@/map/api", () => ({ getMapPins: jest.fn(), hasBasemap: jest.fn() }));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1" }] }) }));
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
});
