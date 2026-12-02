import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { mapLibreMock } from "@/test-support/mapLibreMock";
import type { MapPin } from "./api";
import { CLUSTER_MAX_ZOOM, NativeMap, framePins, pinsToGeoJSON } from "./NativeMap";
import { BASEMAP_URL, GLYPHS_URL, buildMapStyle } from "./mapStyle";

const pin = (id: string, longitude = 1, latitude = 2, kind: MapPin["kind"] = "file"): MapPin => ({ id, kind, longitude, latitude, source: "exif" });

beforeEach(() => {
  jest.clearAllMocks();
  mapLibreMock.source.getClusterExpansionZoom.mockResolvedValue(5);
  mapLibreMock.source.getClusterLeaves.mockResolvedValue([]);
});

function renderMap(over: Partial<React.ComponentProps<typeof NativeMap>> = {}) {
  const onOpen = jest.fn();
  const props = { pins: [pin("f1", 10, 20), pin("f2", 30, 40)], dark: false, hasBasemap: true, fitKey: "w1", onOpen, ...over };
  const view = render(<NativeMap {...props} />);
  return { onOpen, props, ...view };
}
const loaded = () => act(() => { fireEvent(screen.getByTestId("map-native"), "onDidFinishLoadingMap"); });
const press = (feature: unknown) => act(async () => {
  fireEvent(screen.getByTestId("map-source-pins"), "onPress", { nativeEvent: { features: feature ? [feature] : [] } });
});

describe("the style", () => {
  it("draws our own basemap, with place names from the fonts the web app hosts", () => {
    const style = buildMapStyle(false, true);
    expect((style.sources as Record<string, { url?: string }>).protomaps.url).toBe(BASEMAP_URL);
    expect(BASEMAP_URL).toMatch(/^pmtiles:\/\/https:\/\/.+\/api\/map\/basemap$/);
    expect(style.glyphs).toBe(GLYPHS_URL);
    expect(style.layers.map((l) => l.id)).toEqual(expect.arrayContaining(["earth", "water", "places-labels"]));
  });

  it("asks for no tiles when there are none, but can still write the cluster counts", () => {
    const style = buildMapStyle(true, false);
    expect(style.sources).toEqual({});
    expect(style.layers.map((l) => l.id)).toEqual(["background"]);
    expect(style.glyphs).toBe(GLYPHS_URL);
  });
});

describe("the pins", () => {
  it("are handed over as data, a point each, with what a tap needs", () => {
    expect(pinsToGeoJSON([pin("f1", 10, 20), pin("d1", 30, 40, "folder")])).toEqual({
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { id: "f1", kind: "file" }, geometry: { type: "Point", coordinates: [10, 20] } },
        { type: "Feature", properties: { id: "d1", kind: "folder" }, geometry: { type: "Point", coordinates: [30, 40] } },
      ],
    });
  });

  it("are clustered by the engine, counts and single dots on their own layers", () => {
    renderMap();
    const source = screen.getByTestId("map-source-pins");
    expect(source.props.cluster).toBe(true);
    expect(source.props.clusterMaxZoom).toBe(CLUSTER_MAX_ZOOM);
    expect(source.props.data.features).toHaveLength(2);
    expect(screen.getByTestId("map-layer-pin-clusters").props.filter).toEqual(["has", "point_count"]);
    expect(screen.getByTestId("map-layer-pin-counts").props.layout["text-field"]).toEqual(["get", "point_count_abbreviated"]);
    expect(screen.getByTestId("map-layer-pin-dots").props.filter).toEqual(["!", ["has", "point_count"]]);
  });
});

describe("framing", () => {
  it("is a box around pins that are apart, one place for pins that are together", () => {
    expect(framePins([])).toEqual({ kind: "none" });
    expect(framePins([pin("a", 10, 20), pin("b", 30, 40)])).toEqual({ kind: "bounds", bounds: [10, 20, 30, 40] });
    // 2,000 photos with one fallback coordinate must not zoom to the limit.
    const together = framePins([pin("a", 10, 20), pin("b", 10.001, 20.001)]);
    expect(together.kind).toBe("point");
    if (together.kind === "point") {
      expect(together.center[0]).toBeCloseTo(10.0005, 6);
      expect(together.center[1]).toBeCloseTo(20.0005, 6);
    }
  });

  it("happens once the map has loaded, and once per workspace", () => {
    const { rerender, props } = renderMap();
    expect(mapLibreMock.camera.fitBounds).not.toHaveBeenCalled();
    loaded();
    expect(mapLibreMock.camera.fitBounds).toHaveBeenCalledTimes(1);
    expect(mapLibreMock.camera.fitBounds.mock.calls[0][0]).toEqual([10, 20, 30, 40]);
    // A refetch that returns new pins does not drag the view back out.
    rerender(<NativeMap {...props} pins={[...props.pins, pin("f3", 50, 60)]} />);
    expect(mapLibreMock.camera.fitBounds).toHaveBeenCalledTimes(1);
    rerender(<NativeMap {...props} fitKey="w2" />);
    expect(mapLibreMock.camera.fitBounds).toHaveBeenCalledTimes(2);
  });

  it("centres on a single place instead of fitting a box with no size", () => {
    renderMap({ pins: [pin("only", 10, 20)] });
    loaded();
    expect(mapLibreMock.camera.jumpTo).toHaveBeenCalledWith({ center: [10, 20], zoom: 12 });
    expect(mapLibreMock.camera.fitBounds).not.toHaveBeenCalled();
  });
});

describe("a tap", () => {
  const dot = (id: string, kind = "file") => ({ type: "Feature", properties: { id, kind }, geometry: { type: "Point", coordinates: [10, 20] } });
  const cluster = { type: "Feature", properties: { cluster: true, cluster_id: 7, point_count: 12 }, geometry: { type: "Point", coordinates: [10, 20] } };

  it("on a pin opens that file, and a folder pin opens as a folder", async () => {
    const { onOpen } = renderMap();
    await press(dot("f1"));
    expect(onOpen).toHaveBeenLastCalledWith("f1", "file");
    await press(dot("d1", "folder"));
    expect(onOpen).toHaveBeenLastCalledWith("d1", "folder");
  });

  it("on nothing does nothing", async () => {
    const { onOpen } = renderMap();
    await press(null);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("on a cluster zooms to where it comes apart", async () => {
    const { onOpen } = renderMap();
    await press(cluster);
    await waitFor(() => expect(mapLibreMock.camera.easeTo).toHaveBeenCalledWith({ center: [10, 20], zoom: 5, duration: 350 }));
    expect(mapLibreMock.source.getClusterExpansionZoom).toHaveBeenCalledWith(7);
    expect(onOpen).not.toHaveBeenCalled();
  });

  // Photos that share one coordinate never come apart: opening one beats
  // zooming into a pile of stacked dots.
  it("on a cluster that cannot come apart opens its first photo", async () => {
    mapLibreMock.source.getClusterExpansionZoom.mockResolvedValue(CLUSTER_MAX_ZOOM + 1);
    mapLibreMock.source.getClusterLeaves.mockResolvedValue([dot("f9")]);
    const { onOpen } = renderMap();
    await press(cluster);
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("f9", "file"));
    expect(mapLibreMock.source.getClusterLeaves).toHaveBeenCalledWith(7, 1, 0);
    expect(mapLibreMock.camera.easeTo).not.toHaveBeenCalled();
  });

  it("on a cluster the engine cannot answer for still opens something", async () => {
    mapLibreMock.source.getClusterExpansionZoom.mockRejectedValue(new Error("gone"));
    mapLibreMock.source.getClusterLeaves.mockResolvedValue([dot("f9")]);
    const { onOpen } = renderMap();
    await press(cluster);
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("f9", "file"));
  });
});
