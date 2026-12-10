import { render, screen } from "@testing-library/react-native";
import { PlaceCard } from "./PlaceCard";
import { miniMapPoints, MINI_H, MINI_W } from "./TripMiniMap";
import type { PlaceTrip } from "../api";

// The mini-map is decorative and hidden from screen readers, so its queries include hidden elements.
const HIDDEN = { includeHiddenElements: true };

const trip: PlaceTrip = {
  id: "1752300000-1752600000", from: 1752300000, to: 1752600000, from_day: "2025-07-12", to_day: "2025-07-15", count: 3,
  title_places: ["Kaş", "Kalkan"], extra_places: 0, cover_file_ids: ["p1"],
  places: [{ key: "kas", name: "Kaş", country_code: "TR", country: "Türkiye", count: 3 }],
};
const stop = (key: string, latitude: number, longitude: number) => ({ key, name: key, count: 1, latitude, longitude });

describe("PlaceCard", () => {
  it("draws the trip's route in the corner: a line through the stops and a dot for each", () => {
    render(<PlaceCard trip={{ ...trip, stops: [stop("kas", 36.2, 29.64), stop("kalkan", 36.27, 29.41), stop("fethiye", 36.62, 29.12)] }} onPress={jest.fn()} />);
    const map = screen.getByTestId("trip-mini-map", HIDDEN);
    expect(map.props.accessibilityElementsHidden).toBe(true);
    expect(map.props.importantForAccessibility).toBe("no-hide-descendants");
    // The trailing corner, so it follows RTL.
    expect(map.props.style).toMatchObject({ position: "absolute", bottom: 10, end: 10 });
    expect(screen.getByTestId("trip-mini-map-line", HIDDEN)).toBeTruthy();
    expect(screen.getAllByTestId("trip-mini-map-stop", HIDDEN)).toHaveLength(3);
  });

  it("one stop is a dot with no line", () => {
    render(<PlaceCard trip={{ ...trip, stops: [stop("kas", 36.2, 29.64)] }} onPress={jest.fn()} />);
    expect(screen.getAllByTestId("trip-mini-map-stop", HIDDEN)).toHaveLength(1);
    expect(screen.queryByTestId("trip-mini-map-line", HIDDEN)).toBeNull();
  });

  it("has no mini-map with no stops, or from an older server that sends none", () => {
    const { rerender } = render(<PlaceCard trip={{ ...trip, stops: [] }} onPress={jest.fn()} />);
    expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
    rerender(<PlaceCard trip={trip} onPress={jest.fn()} />);
    expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
  });
});

describe("miniMapPoints", () => {
  const inside = (p: { x: number; y: number }) => p.x >= 0 && p.x <= MINI_W && p.y >= 0 && p.y <= MINI_H;

  it("frames the stops inside the drawing, west on the left and north on top", () => {
    const [kas, fethiye] = miniMapPoints([{ latitude: 36.2, longitude: 29.64 }, { latitude: 36.62, longitude: 29.12 }]);
    expect(inside(kas) && inside(fethiye)).toBe(true);
    expect(fethiye.x).toBeLessThan(kas.x);
    expect(fethiye.y).toBeLessThan(kas.y);
  });

  it("puts a single stop in the middle", () => {
    expect(miniMapPoints([{ latitude: 51.5, longitude: -0.12 }])).toEqual([{ x: MINI_W / 2, y: MINI_H / 2 }]);
  });

  it("takes the short way over the antimeridian", () => {
    const [fiji, samoa] = miniMapPoints([{ latitude: -17.7, longitude: 178.1 }, { latitude: -13.8, longitude: -171.8 }]);
    expect(inside(fiji) && inside(samoa)).toBe(true);
    expect(samoa.x).toBeGreaterThan(fiji.x);
  });
});
