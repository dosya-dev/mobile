import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import SearchPlaceScreen from "./[key]";
import { searchAlbumPlace } from "@/album/api";
import { ApiError } from "@/api/errors";

const mockPush = jest.fn();
let mockKey = "123";
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => ({ key: mockKey }),
}));
jest.mock("@/album/useAlbumEnabled", () => ({ useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }) }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), searchAlbumPlace: jest.fn() }));
jest.mock("@/files/FileThumb", () => ({ FileThumb: () => null }));
jest.mock("@/files/VideoPoster", () => ({ VideoPoster: () => null }));
const mockSetViewerList = jest.fn();
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: (sel: (s: { setViewerList: typeof mockSetViewerList }) => unknown) => sel({ setViewerList: mockSetViewerList }),
}));

const mockGet = searchAlbumPlace as jest.Mock;
const place = { key: "123", name: "Kaş", country_code: "TR", country: "Türkiye" };
const item = (id: string, taken: number, archived = false) => ({
  id, name: `${id}.jpg`, size_bytes: 1, mime_type: "image/jpeg", extension: "jpg", created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: taken, archived,
});

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><SearchPlaceScreen /></QueryClientProvider>);
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockKey = "123";
});

describe("Search place screen", () => {
  it("lists the place's photos by month, marks archived ones and opens the viewer with each row's state", async () => {
    // 2025-07-12 and 2025-06-10 (UTC wall clock): two months.
    mockGet.mockResolvedValue({ place, items: [item("p1", 1752300000, true), item("p2", 1749513600)], nextCursor: null, truncated: false });
    renderScreen();
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith("w1", "123", null));
    expect(await screen.findByTestId("photo-p1")).toBeTruthy();
    expect(screen.getByTestId("photo-p2")).toBeTruthy();
    expect(screen.getByText("July 2025")).toBeTruthy();
    expect(screen.getByText("June 2025")).toBeTruthy();
    expect(screen.getByTestId("search-place-country")).toBeTruthy();
    expect(screen.getByTestId("archived-badge-p1")).toBeTruthy();
    expect(screen.queryByTestId("archived-badge-p2")).toBeNull();
    fireEvent.press(screen.getByTestId("photo-p2"));
    expect(mockSetViewerList).toHaveBeenCalledWith([expect.objectContaining({ id: "p1", archived: true }), expect.objectContaining({ id: "p2", archived: false })], "Kaş", "byItem");
    expect(mockPush).toHaveBeenCalledWith(expect.stringContaining("p2"));
  });

  it("loads more on next_cursor and drops ids already shown", async () => {
    mockGet
      .mockResolvedValueOnce({ place, items: [item("p1", 1752300000), item("p2", 1752200000)], nextCursor: "c2", truncated: false })
      .mockResolvedValueOnce({ place, items: [item("p2", 1752200000), item("p3", 1752100000)], nextCursor: null, truncated: false });
    renderScreen();
    await screen.findByTestId("photo-p1");
    await act(async () => { fireEvent(screen.getByTestId("search-place-list"), "endReached"); });
    expect(await screen.findByTestId("photo-p3")).toBeTruthy();
    expect(mockGet).toHaveBeenLastCalledWith("w1", "123", "c2");
    expect(screen.getAllByTestId("photo-p2")).toHaveLength(1);
  });

  it.each(["album_not_enabled", "album_search_not_enabled"])("a deep link where search is off (%s) says not available, not a retry", async (code) => {
    mockGet.mockRejectedValue(new ApiError(code, 404));
    renderScreen();
    expect(await screen.findByTestId("album-off")).toBeTruthy();
    expect(screen.queryByTestId("search-place-error")).toBeNull();
  });

  it("any other failure offers Try again", async () => {
    mockGet.mockRejectedValueOnce(new ApiError("Too many requests", 429)).mockResolvedValueOnce({ place, items: [item("p1", 1752300000)], nextCursor: null, truncated: false });
    renderScreen();
    expect(await screen.findByTestId("search-place-error")).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    expect(await screen.findByTestId("photo-p1")).toBeTruthy();
  });

  it("a country page shows the country's name, without a country line", async () => {
    mockKey = "cc:TR";
    mockGet.mockResolvedValue({ place: { key: "cc:TR", name: "Turkey", country_code: "TR", country: "Turkey" }, items: [item("p1", 1752300000)], nextCursor: null, truncated: false });
    renderScreen();
    await screen.findByTestId("photo-p1");
    expect(screen.queryByTestId("search-place-country")).toBeNull();
  });
});
