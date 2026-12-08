import type { StyleSpecification } from "@maplibre/maplibre-react-native";
import { API_BASE_URL, WEB_ORIGIN } from "@/api/config";

/**
 * The map's style, for the native map view.
 *
 * The same picture the web app draws (apps/web/src/lib/map-style.ts): the
 * Protomaps basemap streamed from our own API as one .pmtiles archive, read
 * by range request, with a small hand-written style and no sprite. The native
 * engine reads `pmtiles://` itself.
 *
 * Place names are on. The WebView map had none, because a page loaded from a
 * string had no origin to serve the glyph fonts from; the native engine
 * fetches them from where the web app already hosts them.
 */
export const BASEMAP_URL = `pmtiles://${API_BASE_URL}/api/map/basemap`;
export const GLYPHS_URL = `${WEB_ORIGIN}/map-assets/fonts/{fontstack}/{range}.pbf`;

export const FONT_REGULAR = "Noto Sans Regular";
export const FONT_MEDIUM = "Noto Sans Medium";

interface Palette {
  water: string; earth: string; landuse: string; roads: string; boundaries: string;
  label: string; waterLabel: string; labelHalo: string;
}
const LIGHT: Palette = {
  water: "#a3d0ef", earth: "#eef1de", landuse: "#c7e2a4", roads: "#ffffff", boundaries: "#b3b9bf",
  label: "#41513a", waterLabel: "#5b86ad", labelHalo: "#ffffff",
};
const DARK: Palette = {
  water: "#0d1b2a", earth: "#1c2b22", landuse: "#223a2a", roads: "#43564c", boundaries: "#3c4c42",
  label: "#b6c0b6", waterLabel: "#6a8aa5", labelHalo: "#0d1b2a",
};

/** What shows behind the pins when there are no tiles to draw. */
export function mapBackground(dark: boolean): string {
  return dark ? "#0f1720" : "#e7ebef";
}

/**
 * `hasBasemap` false gives a flat background with no outside references: the
 * pins still plot, and nothing asks for a tile that is not there. Glyphs stay
 * declared either way, because the cluster counts are text.
 */
export function buildMapStyle(dark: boolean, hasBasemap: boolean): StyleSpecification {
  if (!hasBasemap) {
    return {
      version: 8,
      glyphs: GLYPHS_URL,
      sources: {},
      layers: [{ id: "background", type: "background", paint: { "background-color": mapBackground(dark) } }],
    };
  }
  const c = dark ? DARK : LIGHT;
  return {
    version: 8,
    glyphs: GLYPHS_URL,
    sources: {
      protomaps: { type: "vector", url: BASEMAP_URL, attribution: "© OpenStreetMap" },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": c.water } },
      { id: "earth", type: "fill", source: "protomaps", "source-layer": "earth", paint: { "fill-color": c.earth } },
      { id: "landuse", type: "fill", source: "protomaps", "source-layer": "landuse", paint: { "fill-color": c.landuse } },
      { id: "water", type: "fill", source: "protomaps", "source-layer": "water", paint: { "fill-color": c.water } },
      { id: "roads", type: "line", source: "protomaps", "source-layer": "roads", paint: { "line-color": c.roads, "line-width": 0.7 } },
      { id: "boundaries", type: "line", source: "protomaps", "source-layer": "boundaries", paint: { "line-color": c.boundaries, "line-width": 0.5 } },
      {
        id: "water-labels", type: "symbol", source: "protomaps", "source-layer": "water",
        filter: ["all", ["has", "name"], ["<=", ["coalesce", ["get", "min_zoom"], 0], ["zoom"]]],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": [FONT_REGULAR],
          "text-size": ["interpolate", ["linear"], ["zoom"], 2, 10, 8, 13],
          "text-max-width": 6,
        },
        paint: { "text-color": c.waterLabel, "text-halo-color": c.labelHalo, "text-halo-width": 1 },
      },
      {
        id: "places-labels", type: "symbol", source: "protomaps", "source-layer": "places",
        filter: ["<=", ["coalesce", ["get", "min_zoom"], 0], ["zoom"]],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": [FONT_MEDIUM],
          "text-size": ["interpolate", ["linear"], ["zoom"], 2, 11, 8, 15],
          "text-max-width": 7,
        },
        paint: { "text-color": c.label, "text-halo-color": c.labelHalo, "text-halo-width": 1.3 },
      },
    ] as StyleSpecification["layers"],
  };
}

/**
 * The same map without its basemap text labels, for the trip route map: its own
 * stop labels sit on the map and must not collide with town or country names.
 * Glyphs stay declared, because the route's stop labels are text.
 */
export function buildMapStyleNoLabels(dark: boolean, hasBasemap: boolean): StyleSpecification {
  const style = buildMapStyle(dark, hasBasemap);
  return { ...style, layers: style.layers.filter((l) => l.type !== "symbol") };
}
