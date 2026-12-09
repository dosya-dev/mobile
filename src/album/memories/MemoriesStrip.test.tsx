import { Dimensions, StyleSheet } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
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
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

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

  it.each([
    ["no cards", () => mockGet.mockResolvedValue({ memories_off: false, cards: [] })],
    ["Memories turned off", () => mockGet.mockResolvedValue({ memories_off: true, cards: CARDS })],
    ["a failed read (429)", () => mockGet.mockRejectedValue(new Error("429"))],
  ])("draws nothing with %s", async (_n, arrange) => {
    arrange();
    renderStrip();
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await flush();
    expect(screen.queryByTestId("memories-strip")).toBeNull();
  });

  it("draws nothing while loading", () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    renderStrip();
    expect(screen.queryByTestId("memories-strip")).toBeNull();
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
});
