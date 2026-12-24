import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import AlbumSearchScreen, { SEARCH_DEBOUNCE_MS } from "./search";

const mockPush = jest.fn();
const mockSetParams = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn(), setParams: mockSetParams }),
  useLocalSearchParams: () => mockParams,
}));

let mockState: "loading" | "on" | "off" = "on";
let mockSearchOn = true;
jest.mock("@/album/useAlbumEnabled", () => ({
  useAlbumState: () => mockState,
  useAlbumSearchEnabled: () => mockSearchOn,
  useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }),
}));

const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({
  ...jest.requireActual("@/api"),
  apiRequest: (...a: unknown[]) => mockApiRequest(...a),
}));

// Personas on this phone: Anna (per_1) appears in f1 and f3 only.
const mockEngine = {
  status: jest.fn(async () => ({ state: "ready" })),
  findByName: jest.fn((prefix: string) => ("anna".startsWith(prefix.toLowerCase()) ? [{ id: "per_1", name: "Anna" }] : [])),
  personaPhotos: jest.fn(() => ({ persona: { id: "per_1" }, files: [{ file_id: "f1" }, { file_id: "f3" }], next: null })),
};
let mockPeopleReady = true;
const mockPhotoRows = jest.fn();
jest.mock("@/personas/device/engine-host", () => ({
  personasEngine: () => {
    if (!mockPeopleReady) throw new Error("signed out");
    return mockEngine;
  },
  personasPhotoRows: (...a: unknown[]) => mockPhotoRows(...a),
}));

jest.mock("@/files/FileThumb", () => ({ FileThumb: () => null }));
jest.mock("@/files/VideoPoster", () => ({ VideoPoster: () => null }));
const mockSetViewerList = jest.fn();
let mockHanded: unknown[] = [];
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: (sel: (s: { setViewerList: typeof mockSetViewerList; files: unknown[] }) => unknown) => sel({ setViewerList: mockSetViewerList, files: mockHanded }),
}));

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `${id}.jpg`, size_bytes: 1, mime_type: "image/jpeg", extension: "jpg", created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: 1752300000, archived: false, ...extra,
});
const content = (c: Record<string, unknown> = {}) => ({ available: true, reason: null, can_enable: false, indexing_pending: 0, ...c });
const answer = (a: Record<string, unknown> = {}) => ({ ok: true, places: [], albums: [], items: [], next_cursor: null, content: content(), ...a });

const searchCalls = () => mockApiRequest.mock.calls.filter((c) => String(c[0]).startsWith("/api/albums/search?"));
const paramsOf = (i: number) => new URLSearchParams(String(searchCalls()[i][0]).split("?")[1]);

async function type(text: string) {
  fireEvent.changeText(screen.getByTestId("album-search-input"), text);
}
async function settle() {
  await act(async () => { jest.advanceTimersByTime(SEARCH_DEBOUNCE_MS); });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockParams = {};
  mockHanded = [];
  mockEngine.status.mockImplementation(async () => ({ state: "ready" }));
  mockState = "on";
  mockSearchOn = true;
  mockPeopleReady = true;
  mockApiRequest.mockResolvedValue(answer());
  mockPhotoRows.mockResolvedValue(new Map());
});

afterEach(async () => {
  await act(async () => { jest.runOnlyPendingTimers(); });
  jest.useRealTimers();
});

describe("Album search screen", () => {
  it("says not available when search inside Album is off", () => {
    mockSearchOn = false;
    render(<AlbumSearchScreen />);
    expect(screen.getByTestId("album-off")).toBeTruthy();
    expect(screen.queryByTestId("album-search-input")).toBeNull();
  });

  it("runs once after a 600 ms pause, not on every letter", async () => {
    render(<AlbumSearchScreen />);
    await type("bea");
    await type("beach");
    await act(async () => { jest.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1); });
    expect(searchCalls()).toHaveLength(0);
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(searchCalls()).toHaveLength(1);
    expect(paramsOf(0).get("q")).toBe("beach");
  });

  it("the Search key runs at once and cancels the pending pause", async () => {
    render(<AlbumSearchScreen />);
    await type("beach");
    await act(async () => { fireEvent(screen.getByTestId("album-search-input"), "submitEditing"); });
    await settle();
    expect(searchCalls()).toHaveLength(1);
    expect(mockSetParams).toHaveBeenCalledWith({ q: "beach" });
  });

  it("an older answer never replaces a newer query's results", async () => {
    let first: (v: unknown) => void = () => {};
    mockApiRequest
      .mockImplementationOnce(() => new Promise((r) => { first = r; }))
      .mockResolvedValueOnce(answer({ items: [item("new1")] }));
    render(<AlbumSearchScreen />);
    await type("dogs");
    await settle();
    await type("cats");
    await settle();
    expect(await screen.findByTestId("photo-new1")).toBeTruthy();
    await act(async () => { first(answer({ items: [item("old1")] })); });
    expect(screen.queryByTestId("photo-old1")).toBeNull();
    expect(screen.getByTestId("photo-new1")).toBeTruthy();
    // The first request was aborted when the second started.
    expect((searchCalls()[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  });

  it("a person with other words: ids only, no persona name, id or file_ids in the request, kept on the phone", async () => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1"), item("f2"), item("f3")] }));
    render(<AlbumSearchScreen />);
    await act(async () => {});
    await type("Anna beach 2024");
    await settle();
    expect(searchCalls()).toHaveLength(1);
    const url = String(searchCalls()[0][0]);
    expect(url).not.toMatch(/anna|per_1|file_ids/i);
    const p = paramsOf(0);
    expect(p.get("q")).toBe("beach");
    expect(p.get("ids_only")).toBe("1");
    expect(p.get("from")).toBeTruthy();
    expect(await screen.findByTestId("photo-f1")).toBeTruthy();
    expect(screen.getByTestId("photo-f3")).toBeTruthy();
    expect(screen.queryByTestId("photo-f2")).toBeNull();
  });

  it("a person alone shows that persona's photos and asks the server nothing", async () => {
    mockPhotoRows.mockResolvedValue(new Map([
      ["f1", { id: "f1", name: "f1.jpg", mime_type: "image/jpeg", extension: "jpg", folder_id: "d1", taken_at: 100 }],
      ["f3", { id: "f3", name: "f3.jpg", mime_type: "image/jpeg", extension: "jpg", folder_id: "d1", taken_at: 200 }],
    ]));
    render(<AlbumSearchScreen />);
    await act(async () => {});
    await type("Anna");
    await settle();
    expect(await screen.findByTestId("photo-f1")).toBeTruthy();
    expect(screen.getByTestId("photo-f3")).toBeTruthy();
    expect(searchCalls()).toHaveLength(0);
    // Their archive state is unknown here: no badge, and the viewer offers no archive action.
    expect(screen.queryByTestId("archived-badge-f1")).toBeNull();
    fireEvent.press(screen.getByTestId("photo-f1"));
    expect(mockSetViewerList).toHaveBeenCalledWith([expect.not.objectContaining({ archived: expect.anything() }), expect.anything()], "Anna", "byItem");
  });

  it("a person's Live Photo opens in the viewer with its video", async () => {
    mockPhotoRows.mockResolvedValue(new Map([
      ["f1", { id: "f1", name: "f1.heic", mime_type: "image/heic", extension: "heic", folder_id: "d1", taken_at: 100, live_video_id: "v1" }],
      ["f3", { id: "f3", name: "f3.jpg", mime_type: "image/jpeg", extension: "jpg", folder_id: "d1", taken_at: 200, live_video_id: null }],
    ]));
    render(<AlbumSearchScreen />);
    await act(async () => {});
    await type("Anna");
    await settle();
    fireEvent.press(await screen.findByTestId("photo-f1"));
    expect(mockSetViewerList).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "f3", live_video_id: null }), expect.objectContaining({ id: "f1", live_video_id: "v1" })], "Anna", "byItem");
  });

  it("suggests people named on this phone as the person types", async () => {
    render(<AlbumSearchScreen />);
    await act(async () => {});
    await type("an");
    expect(screen.getByTestId("album-search-person-per_1")).toBeTruthy();
  });

  it("a place opens the place screen; an album opens the album", async () => {
    mockApiRequest.mockResolvedValue(answer({
      places: [{ key: "123", name: "Kaş", country_code: "TR", country: "Türkiye", count: 4, cover_file_id: "f9" }],
      albums: [{ id: "alb_1", title: "Kaş 2024", cover: null, count: 3 }],
      items: [item("f1")],
    }));
    render(<AlbumSearchScreen />);
    await type("kas");
    await settle();
    fireEvent.press(await screen.findByTestId("album-search-place-123"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/search-place/[key]", params: { key: "123" } });
    fireEvent.press(screen.getByTestId("album-search-album-alb_1"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/[id]", params: { id: "alb_1" } });
  });

  it("marks archived hits and hands the viewer each row's archive state", async () => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1", { archived: true }), item("f2")] }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    expect(await screen.findByTestId("archived-badge-f1")).toBeTruthy();
    expect(screen.queryByTestId("archived-badge-f2")).toBeNull();
    fireEvent.press(screen.getByTestId("photo-f2"));
    expect(mockSetViewerList).toHaveBeenCalledWith([expect.objectContaining({ id: "f1", archived: true }), expect.objectContaining({ id: "f2", archived: false })], "beach", "byItem");
  });

  it("says we are still reading, with the count", async () => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1")], content: content({ indexing_pending: 12 }) }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    expect((await screen.findByTestId("search-still-reading")).props.children).toMatch(/12 photos/);
  });

  it("shows the AI search link only when it is off and the viewer may switch it on", async () => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1")], content: content({ available: false, reason: "off", can_enable: true }) }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    fireEvent.press(await screen.findByTestId("search-enable-content"));
    expect(mockPush).toHaveBeenCalledWith("/workspace-settings");
  });

  it.each([
    ["off without rights", { available: false, reason: "off", can_enable: false }],
    ["not in the plan", { available: false, reason: "not_in_plan", can_enable: true }],
    ["not asked", { available: false, reason: null, can_enable: true }],
  ])("shows no AI search link when %s", async (_n, c) => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1")], content: content(c) }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    expect(await screen.findByTestId("photo-f1")).toBeTruthy();
    expect(screen.queryByTestId("search-enable-content")).toBeNull();
    expect(screen.queryByTestId("search-content-busy")).toBeNull();
  });

  it("says content search is busy on reason busy", async () => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1")], content: content({ available: false, reason: "busy" }) }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    expect(await screen.findByTestId("search-content-busy")).toBeTruthy();
  });

  it("a failed search (a 429 too) shows a calm error with Try again", async () => {
    const { ApiError } = jest.requireActual("@/api/errors");
    mockApiRequest.mockRejectedValueOnce(new ApiError("Too many requests", 429)).mockResolvedValueOnce(answer({ items: [item("f1")] }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    expect(await screen.findByTestId("album-search-error")).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    expect(await screen.findByTestId("photo-f1")).toBeTruthy();
  });

  it("says nothing matched", async () => {
    render(<AlbumSearchScreen />);
    await type("zebra");
    await settle();
    expect(await screen.findByText("No photos match “zebra”")).toBeTruthy();
  });

  it("pages on next_cursor and drops ids already shown", async () => {
    mockApiRequest
      .mockResolvedValueOnce(answer({ items: [item("f1"), item("f2")], next_cursor: "c2" }))
      .mockResolvedValueOnce(answer({ items: [item("f2"), item("f3")], next_cursor: null, content: undefined }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    await screen.findByTestId("photo-f1");
    await act(async () => { fireEvent(screen.getByTestId("album-search-results"), "endReached"); });
    expect(await screen.findByTestId("photo-f3")).toBeTruthy();
    expect(paramsOf(1).get("cursor")).toBe("c2");
    expect(screen.getAllByTestId("photo-f2")).toHaveLength(1);
  });

  it("clearing the field returns to the empty search", async () => {
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1")] }));
    render(<AlbumSearchScreen />);
    await type("beach");
    await settle();
    await screen.findByTestId("photo-f1");
    fireEvent.press(screen.getByTestId("album-search-clear"));
    expect(screen.queryByTestId("photo-f1")).toBeNull();
    expect(screen.getByTestId("album-search-input").props.value).toBe("");
  });

  it("a query kept in the route runs again when the screen comes back", async () => {
    mockParams = { q: "beach" };
    mockApiRequest.mockResolvedValue(answer({ items: [item("f1")] }));
    render(<AlbumSearchScreen />);
    expect(await screen.findByTestId("photo-f1")).toBeTruthy();
    expect(screen.getByTestId("album-search-input").props.value).toBe("beach");
    expect(searchCalls()).toHaveLength(1);
  });

  describe("fix round 1", () => {
    it("a route query waits for Personas: the name never travels as q, and ids_only is asked", async () => {
      let ready: (v: { state: string }) => void = () => {};
      mockEngine.status.mockImplementation(() => new Promise((r) => { ready = r; }));
      mockParams = { q: "Anna beach" };
      mockApiRequest.mockResolvedValue(answer({ items: [item("f1"), item("f2")] }));
      render(<AlbumSearchScreen />);
      await act(async () => {});
      expect(searchCalls()).toHaveLength(0);
      await act(async () => { ready({ state: "ready" }); });
      expect(await screen.findByTestId("photo-f1")).toBeTruthy();
      expect(searchCalls()).toHaveLength(1);
      for (const c of mockApiRequest.mock.calls) expect(String(c[0])).not.toMatch(/anna/i);
      expect(paramsOf(0).get("ids_only")).toBe("1");
      expect(paramsOf(0).get("q")).toBe("beach");
      expect(screen.queryByTestId("photo-f2")).toBeNull();
    });

    it("a typed query also waits for Personas before it runs", async () => {
      let ready: (v: { state: string }) => void = () => {};
      mockEngine.status.mockImplementation(() => new Promise((r) => { ready = r; }));
      render(<AlbumSearchScreen />);
      await type("Anna beach");
      await settle();
      expect(searchCalls()).toHaveLength(0);
      await act(async () => { ready({ state: "ready" }); });
      await waitFor(() => expect(searchCalls()).toHaveLength(1));
      expect(String(searchCalls()[0][0])).not.toMatch(/anna/i);
      expect(paramsOf(0).get("ids_only")).toBe("1");
    });

    it("with Personas off the query runs as plain text once it has answered", async () => {
      mockPeopleReady = false;
      render(<AlbumSearchScreen />);
      await act(async () => {});
      await type("Anna beach");
      await settle();
      expect(searchCalls()).toHaveLength(1);
      expect(paramsOf(0).get("q")).toBe("Anna beach");
      expect(paramsOf(0).get("ids_only")).toBeNull();
    });

    it("focusing the field again keeps the results on screen", async () => {
      mockApiRequest.mockResolvedValue(answer({ items: [item("f1")] }));
      render(<AlbumSearchScreen />);
      await act(async () => {});
      await type("2024");
      await settle();
      await screen.findByTestId("photo-f1");
      fireEvent(screen.getByTestId("album-search-input"), "focus");
      expect(screen.getByTestId("photo-f1")).toBeTruthy();
      expect(screen.queryByTestId("album-search-suggestions")).toBeNull();
    });

    it("a row the viewer archived shows the badge when the list comes back", async () => {
      mockApiRequest.mockResolvedValue(answer({ items: [item("f1"), item("f2")] }));
      const view = render(<AlbumSearchScreen />);
      await type("beach");
      await settle();
      await screen.findByTestId("photo-f1");
      expect(screen.queryByTestId("archived-badge-f1")).toBeNull();
      mockHanded = [item("f1", { archived: true }), item("f2")];
      view.rerender(<AlbumSearchScreen />);
      expect(await screen.findByTestId("archived-badge-f1")).toBeTruthy();
    });

    it("clearing the field drops the held query", async () => {
      let ready: (v: { state: string }) => void = () => {};
      mockEngine.status.mockImplementation(() => new Promise((r) => { ready = r; }));
      render(<AlbumSearchScreen />);
      await type("Anna beach");
      await settle();
      fireEvent.press(screen.getByTestId("album-search-clear"));
      await act(async () => { ready({ state: "ready" }); });
      await act(async () => {});
      expect(searchCalls()).toHaveLength(0);
      expect(screen.getByTestId("album-search-input").props.value).toBe("");
    });

    it("editing the field drops the held query", async () => {
      let ready: (v: { state: string }) => void = () => {};
      mockEngine.status.mockImplementation(() => new Promise((r) => { ready = r; }));
      render(<AlbumSearchScreen />);
      await type("Anna beach");
      await settle();
      await type("be");
      await act(async () => { ready({ state: "ready" }); });
      await act(async () => {});
      expect(searchCalls()).toHaveLength(0);
    });

    it("clearing while a page is loading leaves no spinner or stuck cursor behind", async () => {
      let page2: (v: unknown) => void = () => {};
      mockApiRequest
        .mockResolvedValueOnce(answer({ items: [item("f1")], next_cursor: "c2" }))
        .mockImplementationOnce(() => new Promise((r) => { page2 = r; }))
        .mockResolvedValueOnce(answer({ items: [item("f1")], next_cursor: "c2" }))
        .mockResolvedValueOnce(answer({ items: [item("f9")], next_cursor: null }));
      render(<AlbumSearchScreen />);
      await type("beach");
      await settle();
      await screen.findByTestId("photo-f1");
      await act(async () => { fireEvent(screen.getByTestId("album-search-results"), "endReached"); });
      expect(screen.getByTestId("album-search-more")).toBeTruthy();
      fireEvent.press(screen.getByTestId("album-search-clear"));
      await act(async () => { page2(answer({ items: [item("f2")], next_cursor: null })); });
      await type("beach");
      await settle();
      await screen.findByTestId("photo-f1");
      expect(screen.queryByTestId("album-search-more")).toBeNull();
      await act(async () => { fireEvent(screen.getByTestId("album-search-results"), "endReached"); });
      expect(await screen.findByTestId("photo-f9")).toBeTruthy();
      expect(searchCalls()).toHaveLength(4);
      expect(screen.queryByTestId("photo-f2")).toBeNull();
    });

    it("reaching the end twice for one cursor reads that page once", async () => {
      let page2: (v: unknown) => void = () => {};
      mockApiRequest
        .mockResolvedValueOnce(answer({ items: [item("f1")], next_cursor: "c2" }))
        .mockImplementationOnce(() => new Promise((r) => { page2 = r; }));
      render(<AlbumSearchScreen />);
      await type("beach");
      await settle();
      await screen.findByTestId("photo-f1");
      const list = screen.getByTestId("album-search-results");
      await act(async () => { fireEvent(list, "endReached"); fireEvent(list, "endReached"); });
      expect(searchCalls()).toHaveLength(2);
      await act(async () => { page2(answer({ items: [item("f2")], next_cursor: null })); });
      expect(await screen.findByTestId("photo-f2")).toBeTruthy();
    });
  });
});
