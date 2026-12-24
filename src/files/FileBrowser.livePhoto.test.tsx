import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Alert } from "react-native";
import { FileBrowser } from "./FileBrowser";
import { useWorkspaceStore } from "./workspaceStore";
import { useWorkspaces, useFileList } from "./hooks";
import { useViewPrefs, DEFAULT_LIBRARY_LAYOUT } from "./viewPrefs";
import { useFilesView } from "./filesViewStore";

/**
 * What the browser does with a Live Photo, a photo and a video the listing
 * pairs: Delete asks about the video, Move and Copy take it along, and whatever
 * came of it is said. The same in a folder and in the Images view, where the
 * rows come from the library and the folder listing is empty.
 */
const mockRouter = { push: jest.fn() };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  useFocusEffect: (cb: () => void | (() => void)) => { require("react").useEffect(cb, [cb]); },
}));
jest.mock("@/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/account/DeletionBanner", () => ({ DeletionBanner: () => null }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("./hooks", () => ({ useWorkspaces: jest.fn(), useFileList: jest.fn(), useFile: jest.fn(), useSearch: jest.fn() }));
jest.mock("@/workspace/usePermissions", () => ({
  usePermissions: () => ({ can: () => true, permissions: undefined, userId: "u1", roleId: "role_owner", roleName: "owner", rootFolderId: null }),
}));
jest.mock("@/player/controller", () => ({ playFolder: jest.fn(async () => true), playSingleFile: jest.fn(async () => true) }));
const mockLibraryBrowser = jest.fn((_props: unknown) => null);
jest.mock("@/library/LibraryBrowser", () => ({ LibraryBrowser: (props: unknown) => mockLibraryBrowser(props) }));
const mockToast = jest.fn();
jest.mock("@/ui/toast", () => ({ toast: (...a: unknown[]) => mockToast(...a) }));

const mockTrashFile = jest.fn(async (_id: string): Promise<unknown> => ({ ok: true }));
const mockTrashFolder = jest.fn(async (_id: string): Promise<unknown> => ({ ok: true }));
const mockRenameFile = jest.fn(async (_id: string, _name: string): Promise<unknown> => ({ ok: true }));
const mockRenameFolder = jest.fn(async (_id: string, _name: string): Promise<unknown> => ({ ok: true }));
jest.mock("./mutations", () => ({
  ...jest.requireActual("./mutations"),
  trashFile: (id: string) => mockTrashFile(id),
  trashFolder: (id: string) => mockTrashFolder(id),
  renameFile: (id: string, name: string) => mockRenameFile(id, name),
  renameFolder: (id: string, name: string) => mockRenameFolder(id, name),
}));

const FILE = {
  id: "doc", name: "doc.pdf", size_bytes: 10, mime_type: "application/pdf", extension: ".pdf", uploaded_by: "u1", folder_id: "d",
  created_at: 1, updated_at: 1, taken_at: 1, current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0,
  live_video_id: null as string | null, live_photo_id: null as string | null,
};
const STILL = { ...FILE, id: "still", name: "IMG_0042.HEIC", mime_type: "image/heic", extension: ".heic", live_video_id: "movie" };
const MOVIE = { ...FILE, id: "movie", name: "IMG_0042.MOV", mime_type: "video/quicktime", extension: ".mov", live_photo_id: "still" };
const FOLDER = { id: "d1", name: "Archive", created_at: 1, lock_mode: "none", file_count: 0, is_synced: 0, is_hidden: 0, hidden_mode: "none" };

let qc: QueryClient;
let rows = [STILL, MOVIE, FILE];
function renderBrowser() {
  useWorkspaceStore.setState({ activeId: "w1" });
  (useWorkspaces as jest.Mock).mockReturnValue({ data: [{ id: "w1", name: "Workspace 1" }], isLoading: false, isPending: false });
  // In a library view the folder listing is a disabled query: it has no data at all.
  (useFileList as jest.Mock).mockImplementation((_ws, _folder, _filter, _sort, opts) => {
    const data = opts?.enabled === false ? undefined
      : { pages: [{ folders: [FOLDER], files: rows, breadcrumbs: [], pagination: { page: 1, total_pages: 1 } }] };
    return {
      data, isLoading: false, isPending: !data, isError: false, isRefetching: false,
      isFetchingNextPage: false, hasNextPage: false, refetch: jest.fn(), fetchNextPage: jest.fn(),
    };
  });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  render(<QueryClientProvider client={qc}><FileBrowser folderId={null} /></QueryClientProvider>);
}

/** Opens an item's actions sheet, the way each view does it. */
const OPEN_SHEET = {
  "a folder": (id: string) => {
    renderBrowser();
    fireEvent.press(screen.getByTestId(`more-${id}`, { includeHiddenElements: true }));
  },
  "the Images view": (id: string) => {
    useFilesView.setState({ view: "images" });
    renderBrowser();
    const lib = mockLibraryBrowser.mock.calls[mockLibraryBrowser.mock.calls.length - 1][0] as {
      onMore: (f: unknown) => void; onLoadedFiles: (f: unknown[]) => void;
    };
    const stills = rows.filter((f) => f.id !== "movie");
    act(() => lib.onLoadedFiles(stills));
    act(() => lib.onMore(stills.find((f) => f.id === id)));
  },
};
type View = keyof typeof OPEN_SHEET;
const VIEWS = Object.keys(OPEN_SHEET) as View[];

let alert: jest.SpyInstance;
const answers = () => (alert.mock.calls[0]?.[2] ?? []) as { text: string; onPress?: () => void }[];
/** Delete in the sheet, then the confirmation every file gets. */
const pressDelete = async (view: View, id: string) => {
  OPEN_SHEET[view](id);
  fireEvent.press(screen.getByText("Delete"));
  fireEvent.press(screen.getByTestId("confirm"));
  await act(async () => {});
};
const answer = async (text: string) => {
  await act(async () => { answers().find((b) => b.text === text)!.onPress!(); });
};

beforeEach(() => {
  jest.clearAllMocks();
  rows = [STILL, MOVIE, FILE];
  for (const m of [mockTrashFile, mockTrashFolder, mockRenameFile, mockRenameFolder]) m.mockImplementation(async () => ({ ok: true }));
  useViewPrefs.setState({ viewMode: "list", libraryLayout: { ...DEFAULT_LIBRARY_LAYOUT }, hydrated: false });
  alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => {
  alert.mockRestore();
  qc?.clear();
  useFilesView.setState({ view: "all" });
});

describe.each(VIEWS)("deleting a Live Photo in %s", (view) => {
  it("asks about the video, and deletes nothing before the answer", async () => {
    await pressDelete(view, "still");
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][1]).toBe("Also delete its Live Photo video?");
    expect(answers().map((b) => b.text)).toEqual(["Keep video", "Delete both", "Cancel"]);
    expect(mockTrashFile).not.toHaveBeenCalled();
  });

  it("Keep video moves the photo alone to the trash and says so", async () => {
    await pressDelete(view, "still");
    await answer("Keep video");
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Moved to trash"));
    expect(mockTrashFile.mock.calls).toEqual([["still"]]);
  });

  it("Delete both moves the two to the trash and says so", async () => {
    await pressDelete(view, "still");
    await answer("Delete both");
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Moved to trash"));
    expect(mockTrashFile.mock.calls).toEqual([["still"], ["movie"]]);
  });

  it("says when the video could not be deleted", async () => {
    mockTrashFile.mockImplementation(async (id) => { if (id === "movie") throw new Error("This file is locked"); return { ok: true }; });
    await pressDelete(view, "still");
    await answer("Delete both");
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Photo moved to Trash, but its video could not be deleted", "error"));
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it("does not ask about a file that has no video", async () => {
    await pressDelete(view, "doc");
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Moved to trash"));
    expect(alert).not.toHaveBeenCalled();
    expect(mockTrashFile.mock.calls).toEqual([["doc"]]);
  });
});

describe.each(VIEWS)("moving and copying a Live Photo in %s", (view) => {
  it.each([["Move", "move"], ["Copy", "copy"]])("%s hands the picker the video too", (label, mode) => {
    OPEN_SHEET[view]("still");
    fireEvent.press(screen.getByText(label));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: "/pick-destination",
      params: { fileId: "still", mode, twinIds: "movie", workspaceId: "w1" },
    });
  });

  it("names no video for a file that has none", () => {
    OPEN_SHEET[view]("doc");
    fireEvent.press(screen.getByText("Move"));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: "/pick-destination",
      params: { fileId: "doc", mode: "move", workspaceId: "w1" },
    });
  });
});

// An original and its JPEG export play one video, and it belongs to one of them.
describe.each(VIEWS)("a photo in %s that shares another photo's video", (view) => {
  beforeEach(() => { rows = [{ ...STILL, live_video_photo_id: "jpeg" } as typeof STILL, MOVIE, FILE]; });

  it("is deleted without a question about the video, which stays", async () => {
    await pressDelete(view, "still");
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Moved to trash"));
    expect(alert).not.toHaveBeenCalled();
    expect(mockTrashFile.mock.calls).toEqual([["still"]]);
  });

  it("is moved without it", () => {
    OPEN_SHEET[view]("still");
    fireEvent.press(screen.getByText("Move"));
    expect(mockRouter.push.mock.calls[0][0].params).toEqual({ fileId: "still", mode: "move", workspaceId: "w1" });
  });
});

// The rows on screen are from before a change when reading them again failed.
describe("when the folder could not be read again after a change", () => {
  const page = (files: unknown[]) => ({ pages: [{ folders: [], files, breadcrumbs: [], pagination: { page: 1, total_pages: 1 } }], pageParams: [1] });
  const openOutdated = async (read: () => Promise<unknown>) => {
    renderBrowser();
    const [, , filter, sort] = (useFileList as jest.Mock).mock.calls[0];
    const key = ["files", "w1", null, filter, sort];
    qc.setQueryDefaults(key, { queryFn: read, gcTime: Infinity });
    qc.setQueryData(key, page(rows));
    await act(async () => { await qc.invalidateQueries({ queryKey: key, refetchType: "none" }); });
    fireEvent.press(screen.getByTestId("more-still", { includeHiddenElements: true }));
    fireEvent.press(screen.getByText("Move"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    return mockRouter.push.mock.calls[0][0].params;
  };

  it("reads it once more, and goes by what it says now", async () => {
    const read = jest.fn(async () => page([{ ...STILL, live_video_id: "newer" }, FILE]));
    expect((await openOutdated(read)).twinIds).toBe("newer");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("leaves the video where it is when that fails too", async () => {
    expect(await openOutdated(async () => { throw new Error("offline"); })).toEqual({ fileId: "still", mode: "move", workspaceId: "w1" });
  });
});

// The picker shows the folders of the workspace it is told, so the listing says which one its rows are in.
it("moving a folder names the workspace it is in", () => {
  renderBrowser();
  fireEvent.press(screen.getByTestId("more-folder-d1", { includeHiddenElements: true }));
  fireEvent.press(screen.getByText("Move to…"));
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: "/pick-destination",
    params: { folderId: "d1", mode: "move", workspaceId: "w1" },
  });
});

describe("the browser says what became of an action", () => {
  it("a file that could not be deleted: the server's reason, and no success after it", async () => {
    mockTrashFile.mockRejectedValue(new Error("This file is locked"));
    await pressDelete("a folder", "doc");
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("This file is locked", "error"));
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it("a folder moved to the trash", async () => {
    renderBrowser();
    // What the server answers for a folder with three files in it.
    mockTrashFolder.mockResolvedValue({ ok: true, permanent: false, files_affected: 3 });
    fireEvent.press(screen.getByTestId("more-folder-d1", { includeHiddenElements: true }));
    fireEvent.press(screen.getByText("Delete"));
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Moved to trash"));
    expect(mockTrashFolder.mock.calls).toEqual([["d1"]]);
  });

  it.each([["file", "doc", "more-doc", mockRenameFile], ["folder", "d1", "more-folder-d1", mockRenameFolder]])("a %s renamed", async (_what, id, more, rename) => {
    renderBrowser();
    fireEvent.press(screen.getByTestId(more, { includeHiddenElements: true }));
    fireEvent.press(screen.getByText("Rename"));
    fireEvent.changeText(screen.getByTestId("prompt-input"), "new name");
    fireEvent.press(screen.getByTestId("submit"));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Renamed"));
    expect(rename).toHaveBeenCalledWith(id, "new name");
  });
});
