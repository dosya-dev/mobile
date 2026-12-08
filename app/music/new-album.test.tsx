import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import NewAlbum from "./new-album";
import { addItems, createMusicList, ensureMusicHomeFolder, updateMusicList } from "@/music/api";
import { pickDocuments } from "@/upload/pickers";
import { startFromPicker } from "@/upload/startFromPicker";
import { useUploadStore } from "@/upload/store";

const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn(), back: mockBack, replace: mockReplace }),
}));
jest.mock("@/music/useMusicEnabled", () => ({ useMusicState: () => "on", useMusicEnabled: () => true, useMusicWorkspace: () => "w1" }));
jest.mock("@/music/api", () => ({
  ...jest.requireActual("@/music/api"),
  createMusicList: jest.fn(), ensureMusicHomeFolder: jest.fn(), addItems: jest.fn(), updateMusicList: jest.fn(), getLibrary: jest.fn(),
}));
jest.mock("@/upload/pickers", () => ({ pickDocuments: jest.fn(), pickPhotos: jest.fn() }));
jest.mock("@/upload/startFromPicker", () => ({ startFromPicker: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));

const draft = (id: string, name: string) => ({ id, name, uri: `file:///${name}`, size: 10, mime: "audio/mpeg", folderId: null, status: "queued" as const, progress: 0 });
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><NewAlbum /></QueryClientProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  useUploadStore.getState().clear();
  (createMusicList as jest.Mock).mockResolvedValue({ id: "L9", kind: "album", title: "Kind of Blue" });
  (ensureMusicHomeFolder as jest.Mock).mockResolvedValue("FOLDER");
  (addItems as jest.Mock).mockResolvedValue(2);
  (updateMusicList as jest.Mock).mockResolvedValue(null);
  (pickDocuments as jest.Mock).mockResolvedValue([draft("u1", "one.mp3"), draft("u2", "two.mp3")]);
  (startFromPicker as jest.Mock).mockImplementation(async ({ picker, workspaceId, folderId }) => {
    const items = (await picker()).map((d: any) => ({ ...d, workspaceId, folderId }));
    useUploadStore.getState().enqueue(items);
  });
});
afterEach(flush);

describe("New album", () => {
  it("a retry after a failed upload setup reuses the album and adds Files songs once", async () => {
    (ensureMusicHomeFolder as jest.Mock).mockRejectedValueOnce(new Error("boom"));
    renderIt();
    fireEvent.changeText(screen.getByTestId("new-album-title"), "Blue");
    fireEvent.press(screen.getByTestId("new-album-upload"));
    await waitFor(() => screen.getByTestId("new-album-song-1"));
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(ensureMusicHomeFolder).toHaveBeenCalledTimes(1));
    await flush();
    expect(screen.getByTestId("new-album-create").props.accessibilityState.disabled).toBe(false);
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(startFromPicker).toHaveBeenCalledTimes(1));
    expect(createMusicList).toHaveBeenCalledTimes(1);
    expect(ensureMusicHomeFolder).toHaveBeenLastCalledWith("w1", "L9");
    await act(async () => {
      useUploadStore.getState().patch("u1", { status: "done", fileId: "f1" });
      useUploadStore.getState().patch("u2", { status: "done", fileId: "f2" });
    });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: "/music/lists/[id]", params: { id: "L9" } }));
  });

  it("leaving the page before uploads finish does not navigate later", async () => {
    const view = renderIt();
    fireEvent.changeText(screen.getByTestId("new-album-title"), "Blue");
    fireEvent.press(screen.getByTestId("new-album-upload"));
    await waitFor(() => screen.getByTestId("new-album-song-1"));
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(startFromPicker).toHaveBeenCalled());
    view.unmount();
    await act(async () => {
      useUploadStore.getState().patch("u1", { status: "done", fileId: "f1" });
      useUploadStore.getState().patch("u2", { status: "done", fileId: "f2" });
    });
    await flush();
    expect(addItems).toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("create → home folder → uploads land in the album folder and are added in picked order", async () => {
    renderIt();
    fireEvent.changeText(screen.getByTestId("new-album-title"), " Kind of Blue ");
    fireEvent.press(screen.getByTestId("new-album-upload"));
    await waitFor(() => screen.getByTestId("new-album-song-1"));
    expect(screen.getByTestId("new-album-audience").props.children).toBe("Only you");
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(startFromPicker).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "w1", folderId: "FOLDER" })));
    expect(createMusicList).toHaveBeenCalledWith("w1", { kind: "album", title: "Kind of Blue", artist: null, genre: null, album_type: "album", release_date: null });
    expect(ensureMusicHomeFolder).toHaveBeenCalledWith("w1", "L9");

    await act(async () => { useUploadStore.getState().patch("u1", { status: "uploading", progress: 0.4 }); });
    expect(screen.getByTestId("new-album-progress-0").props.children).toBe("40%");

    await act(async () => { useUploadStore.getState().patch("u2", { status: "done", progress: 1, fileId: "f2" }); });
    await flush();
    expect(addItems).not.toHaveBeenCalled();
    await act(async () => { useUploadStore.getState().patch("u1", { status: "done", progress: 1, fileId: "f1" }); });
    await flush();
    expect((addItems as jest.Mock).mock.calls.flatMap((c) => c[2])).toEqual(["f1", "f2"]);
    expect((addItems as jest.Mock).mock.calls[0].slice(0, 2)).toEqual(["w1", "L9"]);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: "/music/lists/[id]", params: { id: "L9" } }));
  });

  it("invalid release date blocks Create", () => {
    renderIt();
    fireEvent.changeText(screen.getByTestId("new-album-title"), "Blue");
    fireEvent.changeText(screen.getByTestId("new-album-release"), "2026-02-30");
    expect(screen.getByTestId("new-album-create").props.accessibilityState.disabled).toBe(true);
    fireEvent.changeText(screen.getByTestId("new-album-release"), "2026-02-28");
    expect(screen.getByTestId("new-album-create").props.accessibilityState.disabled).toBe(false);
    fireEvent.changeText(screen.getByTestId("new-album-release"), "");
    expect(screen.getByTestId("new-album-create").props.accessibilityState.disabled).toBe(false);
  });

  it("an empty title blocks Create", () => {
    renderIt();
    expect(screen.getByTestId("new-album-create").props.accessibilityState.disabled).toBe(true);
  });
});
