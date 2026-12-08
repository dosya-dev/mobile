import { Alert } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AlbumDetailScreen from "./[id]";
import { listLibrary } from "@/library/api";
import { getAlbum } from "@/album/api";
import { apiRequest, ApiError } from "@/api";
import { batchDelete } from "@/files/mutations";
import { toast } from "@/ui/toast";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "alb_1" }),
}));
jest.mock("@/album/useAlbumEnabled", () => ({ useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }) }));
jest.mock("@/library/api", () => ({ ...jest.requireActual("@/library/api"), listLibrary: jest.fn() }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), getAlbum: jest.fn() }));
jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/files/mutations", () => ({ batchDelete: jest.fn(async () => ({ ok: true })) }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockFileThumb = jest.fn((_p: unknown) => null);
jest.mock("@/files/FileThumb", () => ({ FileThumb: (p: unknown) => mockFileThumb(p) }));
jest.mock("@/viewer/viewerStore", () => ({ useViewerList: (sel: (s: { setViewerList: () => void }) => unknown) => sel({ setViewerList: () => {} }) }));

const mockList = listLibrary as jest.Mock;
const mockGet = getAlbum as jest.Mock;
const mockApi = apiRequest as jest.Mock;

const photo = (id: string) => ({
  id, name: `${id}.jpg`, size_bytes: 1, mime_type: "image/jpeg", extension: "jpg", created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: 1718445600,
});
const detail = (over: Record<string, unknown> = {}) => ({
  album: { id: "alb_1", created_by: "u1", title: "Kaş 2024", description: null, cover_file_id: null, home_folder_id: "d1", sort_mode: "taken_desc", created_at: 1, updated_at: 1 },
  access: "owner", members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null }, ...over,
});

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><AlbumDetailScreen /></QueryClientProvider>);
}

// Let in-flight query updates land inside act before the test ends (no stray act() warnings).
afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockResolvedValue(detail());
  mockList.mockResolvedValue({ months: [{ key: "2024-06", label: "June 2024", files: [photo("p1"), photo("p2")] }], next_cursor: null, total: 2, counts: { "2024-06": 2 } });
});

async function selectFirst() {
  fireEvent.press(await screen.findByTestId("album-select"));
  await waitFor(() => expect(screen.getByTestId("album-selection-bar")).toBeTruthy());
  // Tiles toggle through LibraryBrowser's onToggleSelect while selecting.
  fireEvent.press(screen.getByTestId("photo-p1"));
}

describe("Album detail", () => {
  it("lists the album's items through the album route and says when only you see it", async () => {
    renderScreen();
    await waitFor(() => expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "w1", scope: { albumId: "alb_1" } })));
    expect(await screen.findByText("Only you see this album")).toBeTruthy();
    expect(mockGet).toHaveBeenCalledWith("w1", "alb_1");
  });

  it("a shared album says Shared", async () => {
    mockGet.mockResolvedValue(detail({ members: [{ principal_type: "workspace", principal_id: "w1", role: "viewer" }] }));
    renderScreen();
    expect(await screen.findByText("Shared")).toBeTruthy();
  });

  it("a viewer gets neither Add photos nor Select", async () => {
    mockGet.mockResolvedValue(detail({ access: "viewer" }));
    renderScreen();
    await screen.findByTestId("album-privacy");
    expect(screen.queryByTestId("album-add-photos")).toBeNull();
    expect(screen.queryByTestId("album-select")).toBeNull();
  });

  it("a 404 reads as gone, never as someone else's album", async () => {
    mockGet.mockRejectedValue(new ApiError("album_not_found", 404));
    renderScreen();
    expect(await screen.findByTestId("album-gone")).toBeTruthy();
  });

  it("removing photos that live in the album's folder opens the move-or-trash prompt", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockApi.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["p1"] }));
    renderScreen();
    await selectFirst();
    await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/items", { method: "DELETE", body: { workspace_id: "w1", file_ids: ["p1"] } });
    const [title, message, buttons] = alert.mock.calls[0] as [string, string, { text: string; onPress?: () => void; style?: string }[]];
    expect(title).toBe("These photos live in the album's folder");
    expect(message).toMatch(/move them to another folder or to the trash/);
    expect(buttons.map((b) => b.text)).toEqual(["Move to folder", "Move to trash", "Cancel"]);

    buttons[0].onPress?.();
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/pick-destination", params: { fileIds: "p1", mode: "move" } });
    await act(async () => { buttons[1].onPress?.(); });
    expect(batchDelete).toHaveBeenCalledWith(["p1"], "w1");
    alert.mockRestore();
  });

  it("asks the album route for photos and videos mixed", async () => {
    renderScreen();
    await waitFor(() => expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ kind: "media", scope: { albumId: "alb_1" } })));
  });

  it("Add photos picks from photos and videos mixed, without archived ones", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("album-add-photos"));
    await waitFor(() => expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ kind: "media", scope: { archived: "exclude" } })));
  });

  it("move and trash take a Live Photo's twin along", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockList.mockResolvedValue({ months: [{ key: "2024-06", label: "June 2024", files: [{ ...photo("p1"), live_video_id: "v1" }, photo("p2")] }], next_cursor: null, total: 2, counts: { "2024-06": 2 } });
    mockApi.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["p1"] }));
    renderScreen();
    await selectFirst();
    await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
    await waitFor(() => expect(alert).toHaveBeenCalled());
    const buttons = (alert.mock.calls[0] as [string, string, { text: string; onPress?: () => void }[]])[2];
    buttons[0].onPress?.();
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/pick-destination", params: { fileIds: "p1", mode: "move", twinIds: "v1" } });
    await act(async () => { buttons[1].onPress?.(); });
    expect(batchDelete).toHaveBeenCalledWith(["p1", "v1"], "w1");
    alert.mockRestore();
  });

  it("trash sends at most 500 ids per batch-delete", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const held = Array.from({ length: 500 }, (_, i) => `h${i}`);
    mockList.mockResolvedValue({ months: [{ key: "2024-06", label: "June 2024", files: [{ ...photo("p1"), live_video_id: "v1" }] }], next_cursor: null, total: 1, counts: { "2024-06": 1 } });
    mockApi.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["p1", ...held.slice(1)] }));
    renderScreen();
    await selectFirst();
    await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
    await waitFor(() => expect(alert).toHaveBeenCalled());
    const buttons = (alert.mock.calls[0] as [string, string, { text: string; onPress?: () => void }[]])[2];
    await act(async () => { buttons[1].onPress?.(); });
    // 500 held ids plus the twin: two requests, 500 and 1.
    expect((batchDelete as jest.Mock).mock.calls.map((c) => (c[0] as string[]).length)).toEqual([500, 1]);
    expect((batchDelete as jest.Mock).mock.calls[1][0]).toEqual(["v1"]);
    alert.mockRestore();
  });

  it("a 409 that names no photo offers nothing and says something went wrong", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockApi.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder" }));
    renderScreen();
    await selectFirst();
    await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Something went wrong", "error"));
    expect(alert).not.toHaveBeenCalled();
    expect(batchDelete).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it("a second in_home_folder on the pointer follow-up shows the normal error, never the code", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockApi
      .mockRejectedValueOnce(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["p1"] }))
      .mockRejectedValueOnce(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["p2"] }));
    renderScreen();
    fireEvent.press(await screen.findByTestId("album-select"));
    await waitFor(() => expect(screen.getByTestId("album-selection-bar")).toBeTruthy());
    fireEvent.press(screen.getByTestId("photo-p1"));
    fireEvent.press(screen.getByTestId("photo-p2"));
    await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Something went wrong", "error"));
    expect(toast).not.toHaveBeenCalledWith("in_home_folder", "error");
    alert.mockRestore();
  });

  it("a plain pointer is removed without a prompt", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockApi.mockResolvedValue({ ok: true, removed: 1 });
    renderScreen();
    await selectFirst();
    await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/items", expect.objectContaining({ method: "DELETE" })));
    expect(alert).not.toHaveBeenCalled();
    alert.mockRestore();
  });
});
