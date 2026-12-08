// The device zone must differ from UTC before anything reads a date.
process.env.TZ = "America/Los_Angeles";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DayCaption, StoryBody } from "./StoryBody";
import { listLibrary } from "@/library/api";
import { listAlbumCaptions, putAlbumCaption } from "@/album/api";
import type { AlbumBodyProps } from "./types";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }) }));
jest.mock("@/library/api", () => ({ ...jest.requireActual("@/library/api"), listLibrary: jest.fn() }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), listAlbumCaptions: jest.fn(), putAlbumCaption: jest.fn() }));
const mockThumb = jest.fn((_p: unknown) => null);
jest.mock("@/files/FileThumb", () => ({ FileThumb: (p: unknown) => mockThumb(p) }));
const mockSetViewerList = jest.fn();
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: (sel: (s: { setViewerList: typeof mockSetViewerList }) => unknown) => sel({ setViewerList: mockSetViewerList }),
}));

let mockLift = 0;
jest.mock("@/ui/useKeyboardLift", () => ({ useKeyboardLift: () => mockLift }));
const mockScrollToIndex = jest.fn();
jest.mock("@shopify/flash-list", () => {
  const React = jest.requireActual("react");
  const actual = jest.requireActual("@shopify/flash-list");
  const FlashList = React.forwardRef((p: object, ref: React.Ref<unknown>) => {
    React.useImperativeHandle(ref, () => ({ scrollToIndex: mockScrollToIndex }));
    return React.createElement(actual.FlashList, p);
  });
  FlashList.displayName = "FlashList";
  return { ...actual, FlashList };
});

const mockList = listLibrary as jest.Mock;
const mockCaptions = listAlbumCaptions as jest.Mock;
const mockPut = putAlbumCaption as jest.Mock;

const item = (id: string, takenAt: number, mime = "image/jpeg", ext = "jpg") => ({
  id, name: `${id}.${ext}`, size_bytes: 1, mime_type: mime, extension: ext, created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: takenAt,
});
const APR19 = 1776592800; // 2026-04-19 10:00 UTC
const APR19_LATE = 1776641400; // 2026-04-19 23:30 UTC: the 19th in UTC, still the 19th in LA
const APR20_EARLY = 1776645000; // 2026-04-20 00:30 UTC: the 20th in UTC, the 19th (17:30) in LA
const page = (files: ReturnType<typeof item>[]) => ({ months: [{ key: "m", label: "April 2026", files }], next_cursor: null, total: files.length });
const album = { id: "alb_1", created_by: "u1", title: "Deniz turns 6", description: null, cover_file_id: null, home_folder_id: "d1", sort_mode: "taken_asc", layout: "story", created_at: 1, updated_at: 1 };

function renderBody(over: Partial<AlbumBodyProps> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  const props: AlbumBodyProps = {
    wsId: "w1", albumId: "alb_1", album, canEdit: true, selecting: false, selected: new Set(), onToggle: jest.fn(), onLoadedFiles: jest.fn(),
    empty: <></>, ...over,
  };
  render(<QueryClientProvider client={qc}><StoryBody {...props} /></QueryClientProvider>);
  return props;
}

/** The cover draws a "grid" thumb; the tiles draw "photo" ones. */
const coverFileIds = () => mockThumb.mock.calls.map((c) => c[0] as { file: { id: string }; variant: string }).filter((p) => p.variant === "grid").map((p) => p.file.id);

beforeEach(() => {
  jest.clearAllMocks();
  mockCaptions.mockResolvedValue([]);
  mockPut.mockResolvedValue(undefined);
});
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });

describe("StoryBody", () => {
  it("groups days by the UTC date, whatever the device zone", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("b", APR19_LATE), item("c", APR20_EARLY)]));
    renderBody();
    expect(await screen.findByTestId("story-day-2026-04-19")).toBeTruthy();
    expect(screen.getByTestId("story-day-2026-04-20")).toBeTruthy();
    expect(screen.getAllByTestId(/^story-day-/)).toHaveLength(2);
    // The 23:30 UTC photo sits with its UTC day, the 00:30 one on the next.
    expect(within(screen.getByTestId("story-day-2026-04-19")).getByTestId("photo-b")).toBeTruthy();
    expect(within(screen.getByTestId("story-day-2026-04-20")).getByTestId("photo-c")).toBeTruthy();
    // The date heading is the UTC day too.
    expect(within(screen.getByTestId("story-day-2026-04-19")).getByText(/19 April 2026|April 19, 2026/)).toBeTruthy();
  });

  it("asks for the album's items in its own sort order", async () => {
    mockList.mockResolvedValue(page([item("a", APR19)]));
    renderBody();
    await screen.findByTestId("story-day-2026-04-19");
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ sort: "taken_asc", scope: { albumId: "alb_1" } }));
  });

  it("draws the first photo large and the rest two per row", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("b", APR19), item("c", APR19), item("d", APR19), item("e", APR19)]));
    renderBody();
    const day = await screen.findByTestId("story-day-2026-04-19");
    expect(within(within(day).getByTestId("story-large")).getByTestId("photo-a")).toBeTruthy();
    const rows = within(day).getAllByTestId("story-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getAllByTestId(/^photo-/).map((n) => n.props.testID)).toEqual(["photo-b", "photo-c"]);
    expect(within(rows[1]).getAllByTestId(/^photo-/).map((n) => n.props.testID)).toEqual(["photo-d", "photo-e"]);
  });

  it("shows the API caption under its day and offers Add a caption on the others", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("c", APR20_EARLY)]));
    mockCaptions.mockResolvedValue([{ day: "2026-04-19", caption: "Six candles and a lot of noise." }]);
    renderBody();
    const day = await screen.findByTestId("story-day-2026-04-19");
    expect(await within(day).findByText("Six candles and a lot of noise.")).toBeTruthy();
    expect(within(screen.getByTestId("story-day-2026-04-20")).getByText("Add a caption")).toBeTruthy();
  });

  it("an editor taps Add a caption, types and submits once", async () => {
    mockList.mockResolvedValue(page([item("a", APR19)]));
    renderBody();
    fireEvent.press(await screen.findByText("Add a caption"));
    const input = screen.getByTestId("story-caption-input-2026-04-19");
    expect(input.props.maxLength).toBe(280);
    fireEvent.changeText(input, "  Cake time  ");
    fireEvent(input, "submitEditing");
    fireEvent(input, "blur"); // the blur that follows a submit must not save again
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    expect(mockPut).toHaveBeenCalledWith("w1", "alb_1", "2026-04-19", "Cake time");
  });

  it("editing a caption lifts the list over the keyboard and scrolls that day into view", async () => {
    mockList.mockResolvedValue(page([item("a", APR19)]));
    mockCaptions.mockResolvedValue([]);
    mockLift = 300;
    renderBody();
    fireEvent.press(await screen.findByTestId("story-caption-2026-04-19"));
    fireEvent(screen.getByTestId("story-caption-input-2026-04-19"), "focus");
    expect(mockScrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
    expect(screen.getByTestId("story-body").props.contentContainerStyle).toEqual(expect.objectContaining({ paddingBottom: 332 }));
    mockLift = 0;
  });

  it("saving an emptied caption sends an empty one (deletes it)", async () => {
    mockList.mockResolvedValue(page([item("a", APR19)]));
    mockCaptions.mockResolvedValue([{ day: "2026-04-19", caption: "Old" }]);
    renderBody();
    fireEvent.press(await screen.findByText("Old"));
    const input = screen.getByTestId("story-caption-input-2026-04-19");
    fireEvent.changeText(input, "   ");
    fireEvent(input, "submitEditing");
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith("w1", "alb_1", "2026-04-19", ""));
  });

  it("a viewer sees captions but never Add a caption or an input", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("c", APR20_EARLY)]));
    mockCaptions.mockResolvedValue([{ day: "2026-04-19", caption: "Six candles" }]);
    renderBody({ canEdit: false });
    expect(await screen.findByText("Six candles")).toBeTruthy();
    expect(screen.queryByText("Add a caption")).toBeNull();
    expect(screen.queryByTestId(/^story-caption-input/)).toBeNull();
  });

  it("the cover is the first photo, never a video, when the album has no cover", async () => {
    mockList.mockResolvedValue(page([item("v", APR19, "video/mp4", "mp4"), item("p", APR19)]));
    renderBody();
    await screen.findByTestId("story-cover");
    expect(coverFileIds()).toEqual(["p"]);
  });

  it("an album cover wins over the first photo", async () => {
    mockList.mockResolvedValue(page([item("p", APR19)]));
    renderBody({ album: { ...album, cover_file_id: "cov" } });
    await screen.findByTestId("story-cover");
    expect(coverFileIds()).toEqual(["cov"]);
  });

  it("shows the badge, the title and the month with the photo count over the cover", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("b", APR19)]));
    renderBody();
    const cover = await screen.findByTestId("story-cover");
    expect(within(cover).getByText("Story")).toBeTruthy();
    expect(within(cover).getByText("Deniz turns 6")).toBeTruthy();
    expect(within(cover).getByTestId("story-summary").props.children).toMatch(/April 2026 · 2 items/);
  });

  it("reports the files in the order drawn and opens the viewer over them", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("c", APR20_EARLY), item("b", APR19)]));
    const props = renderBody();
    fireEvent.press(await screen.findByTestId("photo-c"));
    expect(mockSetViewerList).toHaveBeenCalledWith(expect.any(Array), "Deniz turns 6");
    expect(mockPush).toHaveBeenCalledWith("/file/c");
    const loaded = (props.onLoadedFiles as jest.Mock).mock.calls.at(-1)[0] as { id: string }[];
    expect(loaded.map((f) => f.id)).toEqual(["a", "b", "c"]);
  });

  it("while selecting a tap toggles", async () => {
    mockList.mockResolvedValue(page([item("a", APR19), item("b", APR19)]));
    const props = renderBody({ selecting: true });
    fireEvent.press(await screen.findByTestId("photo-b"));
    expect(props.onToggle).toHaveBeenCalledWith("b");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("an empty album shows the empty state", async () => {
    mockList.mockResolvedValue(page([]));
    const { Text } = jest.requireActual("react-native");
    renderBody({ empty: <Text testID="empty">empty</Text> });
    expect(await screen.findByTestId("empty")).toBeTruthy();
  });

  it("a recycled caption cell handed another day drops the open draft instead of saving it there", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
    const ui = (day: string) => (
      <QueryClientProvider client={qc}><DayCaption wsId="w1" albumId="alb_1" day={day} caption={undefined} canEdit /></QueryClientProvider>
    );
    const view = render(ui("2026-04-19"));
    fireEvent.press(screen.getByText("Add a caption"));
    fireEvent.changeText(screen.getByTestId("story-caption-input-2026-04-19"), "Cake time");
    view.rerender(ui("2026-04-20"));
    expect(screen.queryByTestId(/^story-caption-input/)).toBeNull();
    expect(screen.getByText("Add a caption")).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(mockPut).not.toHaveBeenCalled();
  });
});
