import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BoardBody } from "./BoardBody";
import { listLibrary } from "@/library/api";
import type { AlbumBodyProps } from "./types";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }) }));
jest.mock("@/library/api", () => ({ ...jest.requireActual("@/library/api"), listLibrary: jest.fn() }));
const mockThumb = jest.fn((_p: unknown) => null);
jest.mock("@/files/FileThumb", () => ({ FileThumb: (p: unknown) => mockThumb(p) }));
const mockSetViewerList = jest.fn();
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: (sel: (s: { setViewerList: typeof mockSetViewerList }) => unknown) => sel({ setViewerList: mockSetViewerList }),
}));

const mockList = listLibrary as jest.Mock;
const item = (id: string, mime = "image/jpeg", ext = "jpg") => ({
  id, name: `${id}.${ext}`, size_bytes: 1, mime_type: mime, extension: ext, created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: 1776592800,
});
const page = (files: ReturnType<typeof item>[], total = files.length) => ({ months: [{ key: "m", label: "April 2026", files }], next_cursor: null, total });
const album = { id: "alb_1", created_by: "u1", title: "Living room ideas", description: null, cover_file_id: null, home_folder_id: "d1", sort_mode: "taken_asc", layout: "board", created_at: 1, updated_at: 1 };

function renderBody(over: Partial<AlbumBodyProps> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  const props: AlbumBodyProps = {
    wsId: "w1", albumId: "alb_1", album, canEdit: true, selecting: false, selected: new Set(), onToggle: jest.fn(), onLoadedFiles: jest.fn(),
    empty: <></>, ...over,
  };
  render(<QueryClientProvider client={qc}><BoardBody {...props} /></QueryClientProvider>);
  return props;
}

beforeEach(() => { jest.clearAllMocks(); });
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });

describe("BoardBody", () => {
  it("asks for the album's items newest uploaded first, whatever its sort_mode", async () => {
    mockList.mockResolvedValue(page([item("a")]));
    renderBody();
    await screen.findByTestId("board-body");
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ sort: "uploaded_desc", scope: { albumId: "alb_1" } }));
  });

  it("deals tiles into two columns alternately, in order", async () => {
    mockList.mockResolvedValue(page([item("a"), item("b"), item("c"), item("d"), item("e")]));
    renderBody();
    const left = await screen.findByTestId("board-col-0");
    const right = screen.getByTestId("board-col-1");
    expect(within(left).getAllByTestId(/^photo-/).map((n) => n.props.testID)).toEqual(["photo-a", "photo-c", "photo-e"]);
    expect(within(right).getAllByTestId(/^photo-/).map((n) => n.props.testID)).toEqual(["photo-b", "photo-d"]);
  });

  it("draws each tile square until the image reports its size, then at its own shape", async () => {
    mockList.mockResolvedValue(page([item("a")]));
    renderBody();
    const tile = await screen.findByTestId("board-tile-a");
    expect(StyleOf(tile).aspectRatio).toBe(1);
    const p = mockThumb.mock.calls.map((c) => c[0] as { file: { id: string }; onImageSize?: (w: number, h: number) => void }).find((x) => x.file.id === "a")!;
    act(() => p.onImageSize!(800, 1200));
    expect(StyleOf(screen.getByTestId("board-tile-a")).aspectRatio).toBeCloseTo(2 / 3);
  });

  it("has no date headings and says 'N photos · newest first'", async () => {
    mockList.mockResolvedValue(page([item("a"), item("b")], 23));
    renderBody();
    expect(await screen.findByTestId("board-summary")).toHaveTextContent(/23 items · newest first/);
    expect(screen.queryByText("April 2026")).toBeNull();
    expect(screen.queryAllByRole("header")).toHaveLength(0);
  });

  it("a tap opens the viewer, a long press starts selecting that photo", async () => {
    mockList.mockResolvedValue(page([item("a"), item("b")]));
    const onBeginSelect = jest.fn();
    const props = renderBody({ onBeginSelect });
    fireEvent.press(await screen.findByTestId("photo-b"));
    expect(mockSetViewerList).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalled();
    fireEvent(screen.getByTestId("photo-a"), "longPress");
    expect(onBeginSelect).toHaveBeenCalledWith("a");
    expect(props.onToggle).not.toHaveBeenCalled();
  });

  it("without onBeginSelect (a viewer or contributor) a long press starts nothing", async () => {
    mockList.mockResolvedValue(page([item("a")]));
    const props = renderBody({ onBeginSelect: undefined });
    await screen.findByTestId("photo-a");
    fireEvent(screen.getByTestId("photo-a"), "longPress");
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("while selecting a tap toggles instead of opening", async () => {
    mockList.mockResolvedValue(page([item("a")]));
    const props = renderBody({ selecting: true });
    fireEvent.press(await screen.findByTestId("photo-a"));
    expect(props.onToggle).toHaveBeenCalledWith("a");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("reports every loaded file", async () => {
    mockList.mockResolvedValue(page([item("a"), item("b")]));
    const props = renderBody();
    await screen.findByTestId("board-body");
    expect(props.onLoadedFiles).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ id: "a" }), expect.objectContaining({ id: "b" })]));
  });

  it("an empty album shows the empty state", async () => {
    mockList.mockResolvedValue(page([]));
    const { Text } = require("react-native");
    renderBody({ empty: <Text testID="empty-marker">empty</Text> });
    expect(await screen.findByTestId("empty-marker")).toBeTruthy();
    expect(screen.queryByTestId("board-body")).toBeNull();
  });
});

function StyleOf(node: { props: { style?: unknown } }): { aspectRatio?: number } {
  const flat = ([] as unknown[]).concat(node.props.style ?? []).flat(5) as Record<string, unknown>[];
  return Object.assign({}, ...flat.filter(Boolean));
}
