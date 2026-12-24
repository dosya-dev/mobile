import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PickDestination from "./pick-destination";
import { useSelectionMoves } from "@/files/selection/selectionMoveStore";
import { ApiError } from "@/api/errors";

const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: (...a: unknown[]) => mockBack(...a) }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));

// Two workspaces, each with folders of its own. "ws_1" is the open one unless a test opens the other.
let mockOpenWs = "ws_1";
jest.mock("@/files/workspaceStore", () => ({
  useWorkspaceStore: (sel: (s: { activeId: string }) => unknown) => sel({ activeId: mockOpenWs }),
}));

/** What the file's own record answers. Every file is in the open workspace unless a test says otherwise. */
type MockRecord = { data?: { workspace_id: string }; isError: boolean; refetch: () => void };
let mockRecord: MockRecord = { data: { workspace_id: "ws_1" }, isError: false, refetch: () => {} };
const mockUseFile = jest.fn((_id: string) => mockRecord);
jest.mock("@/files/hooks", () => {
  const folder = (id: string, name: string) => ({ id, name, created_at: 1, lock_mode: "none", file_count: 0, is_synced: 0, is_hidden: 0, hidden_mode: "none" });
  const TOP: Record<string, unknown[]> = {
    ws_1: [folder("fld_a", "Alpha"), folder("fld_b", "Beta")],
    ws_2: [folder("fld_r", "Reports"), folder("fld_s", "Scans")],
  };
  return {
    useWorkspaces: () => ({ data: [{ id: "ws_1", name: "Personal" }, { id: "ws_2", name: "Acme" }] }),
    useFile: (id: string) => mockUseFile(id),
    useFileList: (ws: string | null, folderId: string | null) => ({
      data: ws ? { pages: [{ folders: folderId === null ? TOP[ws] : [], files: [] }] } : undefined,
      isError: false,
      refetch: () => {},
    }),
  };
});

const mockToast = jest.fn();
jest.mock("@/ui/toast", () => ({ toast: (...a: unknown[]) => mockToast(...a) }));

const mockMoveFile = jest.fn(async () => ({ ok: true }));
const mockMoveFolder = jest.fn(async () => ({ ok: true }));
const mockCopyFile = jest.fn(async () => ({ ok: true }));
jest.mock("@/files/mutations", () => ({
  ...jest.requireActual("@/files/mutations"),
  moveFile: (...a: unknown[]) => mockMoveFile(...(a as [])),
  moveFolder: (...a: unknown[]) => mockMoveFolder(...(a as [])),
  copyFile: (...a: unknown[]) => mockCopyFile(...(a as [])),
}));

function renderPicker() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><PickDestination /></QueryClientProvider>);
}

/** The server refuses this one file, however often it is asked. */
const refuse = (mock: jest.Mock, id: string) =>
  mock.mockImplementation(async (asked: string) => { if (asked === id) throw new Error("The file is locked"); return { ok: true }; });

beforeEach(() => {
  jest.clearAllMocks();
  mockOpenWs = "ws_1";
  mockRecord = { data: { workspace_id: "ws_1" }, isError: false, refetch: () => {} };
});
afterEach(() => { for (const m of [mockMoveFile, mockCopyFile]) m.mockImplementation(async () => ({ ok: true })); });

describe("PickDestination with a selection", () => {
  it("moves every selected file and folder into the chosen folder, toasts the count and goes back", async () => {
    mockParams = { fileIds: "f1,f2", folderIds: "fld_b", mode: "move" };
    renderPicker();
    // The selected folder is not offered as a destination.
    expect(screen.queryByText("Beta")).toBeNull();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockMoveFile).toHaveBeenCalledWith("f1", "fld_a");
    expect(mockMoveFile).toHaveBeenCalledWith("f2", "fld_a");
    expect(mockMoveFolder).toHaveBeenCalledWith("fld_b", "fld_a");
    expect(mockToast).toHaveBeenCalledWith("3 items moved.", "success");
  });

  it("stays on the screen and reports the reason when every item was refused", async () => {
    mockParams = { fileIds: "f1", folderIds: "", mode: "move" };
    mockMoveFile.mockRejectedValueOnce(new Error("The file is locked"));
    renderPicker();
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("The file is locked", "error"));
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("says when a Live Photo video stayed behind although every selected file moved", async () => {
    mockParams = { fileIds: "f1,f2", folderIds: "", twinIds: "movie", twinOf: "f1", mode: "move" };
    refuse(mockMoveFile, "movie");
    renderPicker();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockToast.mock.calls).toEqual([["2 items moved.\n1 Live Photo video could not be moved.\nThe file is locked", "error"]]);
  });

  it("keeps a Live Photo video where it is when its photo was refused", async () => {
    mockParams = { fileIds: "f1,f2", folderIds: "", twinIds: "movie", twinOf: "f1", mode: "move" };
    refuse(mockMoveFile, "f1");
    renderPicker();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockMoveFile).not.toHaveBeenCalledWith("movie", "fld_a");
  });
});

describe("PickDestination with one item", () => {
  it("still moves a single file by id", async () => {
    mockParams = { fileId: "f9", mode: "move" };
    renderPicker();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockMoveFile).toHaveBeenCalledWith("f9", "fld_a");
  });
});

/** The photo and its video are two requests: the second one can fail after the first has gone through. */
describe("PickDestination with one Live Photo", () => {
  const CASES: [mode: "move" | "copy", mock: jest.Mock, done: string, videoLeft: string][] = [
    ["move", mockMoveFile, "Moved", "1 item moved.\n1 Live Photo video could not be moved.\nThe file is locked"],
    ["copy", mockCopyFile, "Copied", "The photo was copied, but its video could not be copied\nThe file is locked"],
  ];

  it.each(CASES)("%s takes the video along, after the photo", async (mode, mock, done) => {
    mockParams = { fileId: "still", twinIds: "movie", mode };
    renderPicker();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mock.mock.calls).toEqual([["still", "fld_a"], ["movie", "fld_a"]]);
    expect(mockToast.mock.calls).toEqual([[done]]);
  });

  it.each(CASES)("%s says when the video was refused, once, and leaves the screen: the photo went", async (mode, mock, _done, videoLeft) => {
    mockParams = { fileId: "still", twinIds: "movie", mode };
    refuse(mock, "movie");
    renderPicker();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockToast.mock.calls).toEqual([[videoLeft, "error"]]);
  });

  it.each(CASES)("%s leaves the video alone when the photo itself was refused", async (mode, mock) => {
    mockParams = { fileId: "still", twinIds: "movie", mode };
    refuse(mock, "still");
    renderPicker();
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockToast.mock.calls).toEqual([["The file is locked", "error"]]));
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mockBack).not.toHaveBeenCalled();
  });
});

describe("PickDestination after a move whose answer was lost", () => {
  const SELECTIONS: [string, Record<string, string>][] = [
    ["one photo", { fileId: "still" }],
    ["a selection", { fileIds: "still", folderIds: "", twinOf: "still" }],
  ];
  it.each(SELECTIONS)("Move here again brings the video of %s too", async (_what, params) => {
    mockParams = { ...params, twinIds: "movie", mode: "move" };
    const at: Record<string, string> = { still: "old", movie: "old" };
    let lost = 2;
    mockMoveFile.mockImplementation((async (id: string, to: string) => {
      if (at[id] === to && lost === 0) throw new ApiError("File is already in this folder", 400, undefined, undefined, { error_code: "same_place" });
      at[id] = to;
      if (lost > 0) { lost--; throw new ApiError("Network request failed", 0); }
      return { ok: true };
    }) as never);
    renderPicker();
    fireEvent.press(screen.getByText("Alpha"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockToast.mock.calls).toEqual([["Network request failed", "error"]]));
    expect(at).toEqual({ still: "fld_a", movie: "old" });
    expect(mockBack).not.toHaveBeenCalled();
    mockToast.mockClear();
    await waitFor(() => { fireEvent.press(screen.getByTestId("apply-destination")); expect(at.movie).toBe("fld_a"); });
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockToast.mock.calls[0][1]).not.toBe("error");
  });
});

// A notification, a link and the offline list open files of any workspace, and
// to the server "no folder" is the top of the file's own workspace.
describe("PickDestination for something of a workspace that is not the open one", () => {
  const CASES: [mode: "move" | "copy", mock: jest.Mock, top: null | undefined][] = [
    ["move", mockMoveFile, null],
    ["copy", mockCopyFile, undefined],
  ];

  it.each(CASES)("%s: shows that workspace's folders, by its name, and puts the file at its top", async (mode, mock, top) => {
    mockParams = { fileId: "f9", workspaceId: "ws_2", mode };
    renderPicker();
    expect(screen.getByText("Reports")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.getByText("Acme")).toBeTruthy();
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mock.mock.calls).toEqual([["f9", top]]);
  });

  it.each(CASES)("%s: asks the file's own record when the screen before did not say where it is", async (mode, mock) => {
    mockParams = { fileId: "f9", mode };
    mockRecord = { data: { workspace_id: "ws_2" }, isError: false, refetch: () => {} };
    renderPicker();
    expect(mockUseFile).toHaveBeenCalledWith("f9");
    expect(screen.queryByText("Alpha")).toBeNull();
    fireEvent.press(screen.getByText("Reports"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mock.mock.calls).toEqual([["f9", "fld_r"]]);
  });

  it("offers no folder and no button until it is known where the file is", () => {
    mockParams = { fileId: "f9", mode: "move" };
    mockRecord = { data: undefined, isError: false, refetch: () => {} };
    renderPicker();
    expect(screen.getByTestId("picker-loading")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
    fireEvent.press(screen.getByTestId("apply-destination"));
    expect(mockMoveFile).not.toHaveBeenCalled();
  });

  it("says so when the file's record does not load, and asks for it again on request", () => {
    mockParams = { fileId: "f9", mode: "move" };
    const refetch = jest.fn();
    mockRecord = { data: undefined, isError: true, refetch };
    renderPicker();
    expect(screen.getByTestId("picker-error")).toBeTruthy();
    fireEvent.press(screen.getByTestId("apply-destination"));
    expect(mockMoveFile).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Try again"));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("moves a folder within its own workspace", async () => {
    mockParams = { folderId: "fld_s", workspaceId: "ws_2", mode: "move" };
    renderPicker();
    expect(screen.queryByText("Scans")).toBeNull();
    fireEvent.press(screen.getByText("Reports"));
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(mockMoveFolder).toHaveBeenCalledWith("fld_s", "fld_r");
  });

  it("keeps showing the workspace of the selection when another one is opened meanwhile", () => {
    mockParams = { fileIds: "f1", folderIds: "", workspaceId: "ws_1", mode: "move" };
    const view = renderPicker();
    expect(screen.queryByText("Personal")).toBeNull();
    mockOpenWs = "ws_2";
    view.rerender(<QueryClientProvider client={new QueryClient()}><PickDestination /></QueryClientProvider>);
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.queryByText("Reports")).toBeNull();
  });
});

describe("PickDestination tells the browser its selection moved", () => {
  beforeEach(() => useSelectionMoves.setState({ moved: null }));

  it("records the browser's token once the selection move succeeds", async () => {
    mockParams = { fileIds: "f1", folderIds: "", mode: "move", moveToken: "tok-1" };
    renderPicker();
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(useSelectionMoves.getState().moved).toBe("tok-1");
  });

  // Ruling: the selection ends once ANY item moved, even when others failed.
  it("records the token and goes back on a partial success", async () => {
    mockParams = { fileIds: "f1,f2", folderIds: "", mode: "move", moveToken: "tok-3" };
    mockMoveFile.mockRejectedValueOnce(new Error("The file is locked"));
    renderPicker();
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(useSelectionMoves.getState().moved).toBe("tok-3");
    expect(mockToast).toHaveBeenCalledWith(expect.any(String), "error");
  });

  it("records nothing when every item was refused", async () => {
    mockParams = { fileIds: "f1", folderIds: "", mode: "move", moveToken: "tok-2" };
    mockMoveFile.mockRejectedValueOnce(new Error("The file is locked"));
    renderPicker();
    fireEvent.press(screen.getByTestId("apply-destination"));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("The file is locked", "error"));
    expect(useSelectionMoves.getState().moved).toBeNull();
  });
});
