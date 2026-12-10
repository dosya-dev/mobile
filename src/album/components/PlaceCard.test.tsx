import { render, screen } from "@testing-library/react-native";
import { StaticMapImageManager } from "@maplibre/maplibre-react-native";
import { PlaceCard } from "./PlaceCard";
import { resetTripSnapshots } from "../tripSnapshot";
import type { PlaceTrip } from "../api";

jest.mock("@/map/api", () => ({ hasBasemap: jest.fn(async () => true) }));

const createImage = StaticMapImageManager.createImage as unknown as jest.Mock;

// The mini-map is decorative and hidden from screen readers, so its queries include hidden elements.
const HIDDEN = { includeHiddenElements: true };

const trip: PlaceTrip = {
  id: "1752300000-1752600000", from: 1752300000, to: 1752600000, from_day: "2025-07-12", to_day: "2025-07-15", count: 3,
  title_places: ["Kaş", "Kalkan"], extra_places: 0, cover_file_ids: ["p1"],
  places: [{ key: "kas", name: "Kaş", country_code: "TR", country: "Türkiye", count: 3 }],
};
const stop = (key: string, latitude: number, longitude: number) => ({ key, name: key, count: 1, latitude, longitude });

beforeEach(() => {
  resetTripSnapshots();
  createImage.mockReset();
  createImage.mockResolvedValue("data:image/png;base64,AAAA");
});

describe("PlaceCard", () => {
  it("draws the trip's route over a picture of the map in the corner once the picture is ready", async () => {
    render(<PlaceCard trip={{ ...trip, stops: [stop("kas", 36.2, 29.64), stop("kalkan", 36.27, 29.41), stop("fethiye", 36.62, 29.12)] }} onPress={jest.fn()} />);
    const map = await screen.findByTestId("trip-mini-map", HIDDEN);
    expect(map.props.accessibilityElementsHidden).toBe(true);
    expect(map.props.importantForAccessibility).toBe("no-hide-descendants");
    // The trailing corner, so it follows RTL.
    expect(map.props.style).toMatchObject({ position: "absolute", bottom: 10, end: 10 });
    expect(screen.getByTestId("trip-mini-map-picture", HIDDEN).props.source).toEqual({ uri: "data:image/png;base64,AAAA" });
    expect(screen.getByTestId("trip-mini-map-line", HIDDEN)).toBeTruthy();
    expect(screen.getAllByTestId("trip-mini-map-stop", HIDDEN)).toHaveLength(3);
    expect(createImage).toHaveBeenCalledTimes(1);
  });

  it("shows nothing in the corner while the picture is still being made", () => {
    // Fake timers: the pending snapshot's give-up timer is thrown away with them.
    jest.useFakeTimers();
    try {
      createImage.mockReturnValue(new Promise(() => {}));
      render(<PlaceCard trip={{ ...trip, stops: [stop("kas", 36.2, 29.64), stop("fethiye", 36.62, 29.12)] }} onPress={jest.fn()} />);
      expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it("shows nothing when no picture can be made", async () => {
    createImage.mockRejectedValue(new Error("snapshot failed"));
    render(<PlaceCard trip={{ ...trip, stops: [stop("kas", 36.2, 29.64), stop("fethiye", 36.62, 29.12)] }} onPress={jest.fn()} />);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(createImage).toHaveBeenCalled();
    expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
  });

  it("has no mini-map for a one-stop trip, and never asks for a picture", async () => {
    render(<PlaceCard trip={{ ...trip, stops: [stop("kas", 36.2, 29.64)] }} onPress={jest.fn()} />);
    await new Promise((r) => setImmediate(r));
    expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
    expect(createImage).not.toHaveBeenCalled();
  });

  it("has no mini-map with no stops, or from an older server that sends none", () => {
    const { rerender } = render(<PlaceCard trip={{ ...trip, stops: [] }} onPress={jest.fn()} />);
    expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
    rerender(<PlaceCard trip={trip} onPress={jest.fn()} />);
    expect(screen.queryByTestId("trip-mini-map", HIDDEN)).toBeNull();
    expect(createImage).not.toHaveBeenCalled();
  });
});
