import { Dimensions, StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoriesStrip } from "./MemoriesStrip";
import { getMemories } from "../api";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("../api", () => ({ ...jest.requireActual("../api"), getMemories: jest.fn() }));
jest.mock("@/auth/authStore", () => ({ ...jest.requireActual("@/auth/authStore"), getAccessToken: () => "tok" }));
const mockGet = getMemories as jest.Mock;

const CARDS = [
  { key: "otd:2023-12-09", kind: "on_this_day", title_parts: { years_ago: 3, window: "day" }, from: 1, to: 2, count: 4, cover_file_id: "f1" },
  { key: "trip:1749722400-1749895200", kind: "recent_trip", title_parts: { places: ["Kaş"] }, from: 1, to: 2, count: 9, cover_file_id: "f2" },
];

function renderStrip() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoriesStrip wsId="w1" /></QueryClientProvider>);
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

describe("MemoriesStrip", () => {
  it("draws a card per memory, named for screen readers, and a card opens its story", async () => {
    mockGet.mockResolvedValue({ memories_off: false, cards: CARDS });
    renderStrip();
    expect(await screen.findByTestId("memories-strip")).toBeTruthy();
    expect(mockGet).toHaveBeenCalledWith("w1", { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(screen.getByLabelText("Open memory 3 years ago")).toBeTruthy();
    expect(screen.getByText("Your trip to Kaş")).toBeTruthy();
    fireEvent.press(screen.getByTestId("memory-card-trip:1749722400-1749895200"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/memory/[key]", params: { key: "trip:1749722400-1749895200" } });
  });

  it("says there are no memories today in a compact card, with nothing to press", async () => {
    mockGet.mockResolvedValue({ memories_off: false, cards: [] });
    renderStrip();
    expect(await screen.findByTestId("memories-empty")).toBeTruthy();
    expect(screen.getByText("No memories today")).toBeTruthy();
    expect(screen.getByText("Photos from this day in past years land here. Check back tomorrow.")).toBeTruthy();
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says Memories are off, and Turn on opens the settings", async () => {
    mockGet.mockResolvedValue({ memories_off: true, cards: CARDS });
    renderStrip();
    expect(await screen.findByTestId("memories-off")).toBeTruthy();
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Turn on" }));
    expect(mockPush).toHaveBeenCalledWith("/album/memories-settings");
  });

  it("says a failed read (429) failed, never 'no memories', and Try again reads again", async () => {
    mockGet.mockRejectedValue(new Error("429"));
    renderStrip();
    expect(await screen.findByTestId("memories-error")).toBeTruthy();
    expect(screen.getByText("Couldn't load memories")).toBeTruthy();
    expect(screen.queryByText("No memories today")).toBeNull();
    expect(screen.getByTestId("empty-state-badge", { includeHiddenElements: true })).toBeTruthy();
    mockGet.mockResolvedValue({ memories_off: false, cards: CARDS });
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("memories-strip")).toBeTruthy();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it("draws nothing while loading", () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    renderStrip();
    expect(screen.queryByTestId("memories-strip")).toBeNull();
    expect(screen.queryByTestId("memories-state")).toBeNull();
  });

  it.each([
    ["a small screen (under 700 pt tall)", 667, { width: 96, height: 128 }],
    ["a taller screen", 844, { width: 120, height: 168 }],
  ])("sizes the cards for %s", async (_n, height, size) => {
    const real = Dimensions.get;
    jest.spyOn(Dimensions, "get").mockImplementation((dim) => (dim === "window" ? { width: 375, height, scale: 2, fontScale: 1 } : real(dim)));
    mockGet.mockResolvedValue({ memories_off: false, cards: CARDS });
    renderStrip();
    const card = await screen.findByTestId("memory-card-otd:2023-12-09");
    expect(StyleSheet.flatten(card.props.style)).toEqual(expect.objectContaining(size));
  });

  it("keeps the row to its cards' height and gives each card a plain size", async () => {
    mockGet.mockResolvedValue({ memories_off: false, cards: CARDS });
    renderStrip();
    const card = await screen.findByTestId("memory-card-otd:2023-12-09");
    // A style function is dropped by NativeWind next to a className.
    expect(typeof card.props.style).not.toBe("function");
    expect(StyleSheet.flatten(screen.getByTestId("memories-strip-row").props.style)).toEqual(expect.objectContaining({ flexGrow: 0 }));
  });
});
