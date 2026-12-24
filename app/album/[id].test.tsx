import { Alert } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AlbumDetailScreen from "./[id]";
import { listLibrary } from "@/library/api";
import { getAlbum, getAlbumPlaces, listAlbumLinks } from "@/album/api";
import { apiRequest, ApiError } from "@/api";
import { batchDelete } from "@/files/mutations";
import { toast } from "@/ui/toast";
import { TOKENS_LIGHT } from "@/theme/tokens";
import { ActionSheet } from "@/ui/ActionSheet";

// The map is hidden from screen readers (the numbered sections say the same), so its queries include hidden elements.
const HIDDEN = { includeHiddenElements: true };
// The app's header colours (the root Stack's: card background, primaryText tint), light theme in tests.
const SOLID = { headerStyle: { backgroundColor: TOKENS_LIGHT.card }, headerTintColor: TOKENS_LIGHT.primaryText, headerShadowVisible: false };
const OVER_COVER = { headerTransparent: true, headerStyle: { backgroundColor: "transparent" }, headerTintColor: "#ffffff", headerShadowVisible: false, title: "" };
// No navigator in tests: the fallback, the status bar inset (0 under the test safe-area mock) plus 56.
const UNDER_HEADER = 56;
const mockPush = jest.fn();
// `options` is what the native stack ends up with: Stack.Screen goes through
// navigation.setOptions, which MERGES each object into the earlier ones, so a key
// a later render leaves out keeps its old value.
const mockHeader: { right?: () => unknown; options: Record<string, unknown> } = { options: {} };
jest.mock("expo-router", () => ({
  Stack: { Screen: (p: { options?: { headerRight?: () => unknown } }) => { mockHeader.right = p.options?.headerRight; Object.assign(mockHeader.options, p.options); return null; } },
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "alb_1" }),
}));
let mockLinksOn = false;
jest.mock("@/album/useAlbumEnabled", () => ({
  useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }),
  useAlbumLinksEnabled: () => mockLinksOn,
}));
const mockPerms: Record<string, boolean> = { create_share_links: true };
jest.mock("@/workspace/usePermissions", () => ({ usePermissions: () => ({ can: (p: string) => mockPerms[p] ?? false }) }));
jest.mock("@/album/links/AlbumLinkSheet", () => ({
  AlbumLinkSheet: (p: { visible: boolean }) => {
    const { Text } = jest.requireActual("react-native");
    return p.visible ? <Text testID="album-link-sheet-stub">sheet</Text> : null;
  },
}));
jest.mock("@/library/api", () => ({ ...jest.requireActual("@/library/api"), listLibrary: jest.fn() }));
jest.mock("@/album/api", () => ({ ...jest.requireActual("@/album/api"), getAlbum: jest.fn(), getAlbumPlaces: jest.fn(), listAlbumLinks: jest.fn() }));
jest.mock("@/map/api", () => ({ ...jest.requireActual("@/map/api"), hasBasemap: jest.fn(async () => false) }));
jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/files/mutations", () => ({ batchDelete: jest.fn(async () => ({ ok: true })) }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockFileThumb = jest.fn((_p: unknown) => null);
jest.mock("@/files/FileThumb", () => ({ FileThumb: (p: unknown) => mockFileThumb(p) }));
jest.mock("@/viewer/viewerStore", () => ({
  useViewerList: Object.assign((sel: (s: { setViewerList: () => void }) => unknown) => sel({ setViewerList: () => {} }), { getState: () => ({ markChanged: () => {} }) }),
}));

const mockList = listLibrary as jest.Mock;
const mockGet = getAlbum as jest.Mock;
const mockPlaces = getAlbumPlaces as jest.Mock;
const mockApi = apiRequest as jest.Mock;
const mockLinks = listAlbumLinks as jest.Mock;

const photo = (id: string) => ({
  id, name: `${id}.jpg`, size_bytes: 1, mime_type: "image/jpeg", extension: "jpg", created_at: 1, updated_at: 1,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0, folder_id: "d1", taken_at: 1718445600,
});
const detail = (over: Record<string, unknown> = {}) => ({
  album: { id: "alb_1", created_by: "u1", title: "Kaş 2024", description: null, cover_file_id: null, home_folder_id: "d1", sort_mode: "taken_desc", created_at: 1, updated_at: 1 },
  access: "owner", members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null }, ...over,
});

let lastClient: QueryClient;
function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  lastClient = qc;
  return render(<QueryClientProvider client={qc}><AlbumDetailScreen /></QueryClientProvider>);
}

// Let in-flight query updates land inside act before the test ends (no stray act() warnings).
afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockHeader.options = {};
  mockHeader.right = undefined;
  mockLinksOn = false;
  mockPerms.create_share_links = true;
  mockLinks.mockResolvedValue([]);
  mockGet.mockResolvedValue(detail());
  mockList.mockResolvedValue({ months: [{ key: "2024-06", label: "June 2024", files: [photo("p1"), photo("p2")] }], next_cursor: null, total: 2, counts: { "2024-06": 2 } });
});

async function selectFirst() {
  fireEvent.press(await screen.findByTestId("album-select"));
  await waitFor(() => expect(screen.getByTestId("album-selection-bar")).toBeTruthy());
  // Tiles toggle through LibraryBrowser's onToggleSelect while selecting.
  fireEvent.press(screen.getByTestId("photo-p1"));
}

/** The question about a photo's video comes second, and nothing goes to the trash before its answer. */
const alertButtons = (alert: jest.SpyInstance, nth: number) => alert.mock.calls[nth][2] as { text: string; onPress?: () => void }[];
const deleteBoth = async (alert: jest.SpyInstance) => {
  expect(batchDelete).not.toHaveBeenCalled();
  await act(async () => { alertButtons(alert, 1).find((b) => b.text === "Delete both")!.onPress!(); });
};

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

  it("an editor finds Change kind in the More menu, named with the album's kind, and it opens the sheet on that kind", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    const view = renderScreen();
    await view.findByText("Only you see this album");
    const header = render(<>{mockHeader.right?.() as never}</>);
    // The header keeps one sharing icon; the layout switch is a named row in the menu.
    expect(header.queryByLabelText("Change kind")).toBeNull();
    fireEvent.press(header.getByLabelText("More options"));
    expect(await view.findByLabelText("Change kind, Story")).toBeTruthy();
    // Run the row from the sheet's props: a press inside this screen's ActionSheet does not reach it in the test renderer.
    act(() => { view.UNSAFE_getByType(ActionSheet).props.actions.find((a: { label: string }) => a.label === "Change kind").onPress(); });
    expect(await view.findByText("Change how this album looks")).toBeTruthy();
    expect(view.getByTestId("kind-story").props.accessibilityState.checked).toBe(true);
  });

  it("a Story album's header is transparent over the cover, white, with no title text, and keeps sharing and the More menu", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    renderScreen();
    await screen.findByTestId("story-cover");
    expect(mockHeader.options).toEqual(expect.objectContaining(OVER_COVER));
    const header = render(<>{mockHeader.right?.() as never}</>);
    expect(header.getByLabelText("More options")).toBeTruthy();
    expect(header.getByLabelText("Who can see it")).toBeTruthy();
  });

  it("a Story album's cover is the first thing in the list, the description and actions follow it", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story", description: "A day by the sea" } }));
    renderScreen();
    const cover = await screen.findByTestId("story-cover");
    const body = screen.getByTestId("story-body");
    const names = (n: { children?: unknown[] }): string[] => (n.children ?? []).flatMap((c) => (typeof c === "object" && c ? [(c as { props?: { testID?: string } }).props?.testID ?? "", ...names(c as { children?: unknown[] })] : []));
    const order = names(body as never).filter((x) => ["story-cover", "album-privacy", "album-add-photos"].includes(x));
    expect(order[0]).toBe("story-cover");
    expect(order).toContain("album-add-photos");
    expect(cover).toBeTruthy();
    expect(screen.getByText("A day by the sea")).toBeTruthy();
  });

  it("a Story's header stays transparent-positioned but turns solid once the list scrolls past the cover, and clear again on the way back", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    renderScreen();
    const list = await screen.findByTestId("story-body");
    const scroll = (y: number) => act(() => { fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 400, height: 2000 }, layoutMeasurement: { width: 400, height: 800 } } }); });
    scroll(100);
    expect(mockHeader.options).toEqual(expect.objectContaining(OVER_COVER));
    scroll(500);
    // headerTransparent never flips (that would re-layout the list mid-scroll); the look changes through explicit keys.
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: true, title: "Kaş 2024" }));
    scroll(0);
    expect(mockHeader.options).toEqual(expect.objectContaining(OVER_COVER));
  });

  it("switching a Story to a Gallery past the cover leaves a normal opaque header", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    renderScreen();
    const list = await screen.findByTestId("story-body");
    act(() => { fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: 500 }, contentSize: { width: 400, height: 2000 }, layoutMeasurement: { width: 400, height: 800 } } }); });
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "gallery" } }));
    await act(async () => { await lastClient.invalidateQueries(); });
    expect(await screen.findByTestId("library-list")).toBeTruthy();
    expect(screen.queryByTestId("story-cover")).toBeNull();
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: false, title: "Kaş 2024" }));
  });

  it("switching a Story to a Gallery over the cover leaves a normal opaque header", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    renderScreen();
    await screen.findByTestId("story-cover");
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "gallery" } }));
    await act(async () => { await lastClient.invalidateQueries(); });
    expect(await screen.findByTestId("library-list")).toBeTruthy();
    expect(screen.queryByTestId("story-cover")).toBeNull();
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: false, title: "Kaş 2024" }));
  });

  it("after an error and a retry the header is transparent again at the top of the cover", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    renderScreen();
    const list = await screen.findByTestId("story-body");
    act(() => { fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: 500 }, contentSize: { width: 400, height: 2000 }, layoutMeasurement: { width: 400, height: 800 } } }); });
    expect(mockHeader.options).toEqual(expect.objectContaining(SOLID));
    mockList.mockRejectedValue(new ApiError("boom", 500));
    await act(async () => { await lastClient.invalidateQueries(); });
    fireEvent.press(await screen.findByText("Try again"));
    mockList.mockResolvedValue({ months: [{ key: "2024-06", label: "June 2024", files: [photo("p1")] }], next_cursor: null, total: 1, counts: { "2024-06": 1 } });
    await act(async () => { await lastClient.invalidateQueries(); });
    await screen.findByTestId("story-cover");
    expect(mockHeader.options).toEqual(expect.objectContaining(OVER_COVER));
  });

  it("a Story still loading its photos shows the actions row", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    mockList.mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(await screen.findByTestId("story-loading")).toBeTruthy();
    expect(screen.getByTestId("album-add-photos")).toBeTruthy();
    // No cover yet: a solid header, and the content starts below it (the header still floats over the screen).
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: true, title: "Kaş 2024" }));
    expect(screen.getByTestId("story-under-header").props.style).toEqual(expect.objectContaining({ paddingTop: UNDER_HEADER }));
  });

  it("a Story whose photos fail to load still shows the actions row", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    mockList.mockRejectedValue(new ApiError("boom", 500));
    renderScreen();
    expect(await screen.findByTestId("story-error")).toBeTruthy();
    expect(screen.getByTestId("album-add-photos")).toBeTruthy();
    expect(screen.getByTestId("album-privacy")).toBeTruthy();
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: true, title: "Kaş 2024" }));
    expect(screen.getByTestId("story-under-header").props.style).toEqual(expect.objectContaining({ paddingTop: UNDER_HEADER }));
  });

  it("an empty Story has a solid header and starts below it", async () => {
    mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout: "story" } }));
    mockList.mockResolvedValue({ months: [], next_cursor: null, total: 0, counts: {} });
    renderScreen();
    expect(await screen.findByTestId("album-detail-empty")).toBeTruthy();
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: true, title: "Kaş 2024" }));
    expect(screen.getByTestId("story-under-header").props.style).toEqual(expect.objectContaining({ paddingTop: UNDER_HEADER }));
  });

  it("while the album itself loads the header is the normal opaque one", async () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(await screen.findByTestId("album-detail-loading")).toBeTruthy();
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerTransparent: false }));
  });

  it("a Gallery album keeps the normal opaque header with its title", async () => {
    renderScreen();
    await screen.findByTestId("album-privacy");
    expect(mockHeader.options).toEqual(expect.objectContaining({ ...SOLID, headerShown: true, headerTransparent: false, title: "Kaş 2024" }));
  });

  it("a viewer's header has no Change kind", async () => {
    mockGet.mockResolvedValue(detail({ access: "viewer" }));
    renderScreen();
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(mockHeader.right).toBeUndefined();
    expect(screen.queryByText("Change how this album looks")).toBeNull();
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
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/pick-destination", params: { workspaceId: "w1", fileIds: "p1", mode: "move" } });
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
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/pick-destination", params: { workspaceId: "w1", fileIds: "p1", mode: "move", twinIds: "v1", twinOf: "p1" } });
    await act(async () => { buttons[1].onPress?.(); });
    await deleteBoth(alert);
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
    await act(async () => { alertButtons(alert, 1).find((b) => b.text === "Move to trash")!.onPress!(); });
    // 500 held ids plus the twin: too many for one request.
    const sent = (batchDelete as jest.Mock).mock.calls.map((c) => c[0] as string[]);
    expect(sent.every((ids) => ids.length <= 500)).toBe(true);
    expect(sent.flat().sort()).toEqual(["p1", ...held.slice(1), "v1"].sort());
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
  describe("by kind", () => {
    const trip = () => detail({ album: { ...detail().album, layout: "trip" } });
    const places = {
      sections: [{ key: "kas", name: "Kaş", country_code: "TR", country: "Türkiye", latitude: 36.2, longitude: 29.64, from_day: "2024-06-15", to_day: "2024-06-15", count: 2, items: [photo("p1"), photo("p2")] }],
      noLocation: [photo("p3")],
      truncated: false,
    };

    it("a Trip album shows its places, not the timeline grid", async () => {
      mockGet.mockResolvedValue(trip());
      mockPlaces.mockResolvedValue(places);
      renderScreen();
      expect(await screen.findByTestId("trip-map", HIDDEN)).toBeTruthy();
      expect(mockPlaces).toHaveBeenCalledWith("w1", "alb_1");
      expect(screen.getByTestId("trip-section-place-0")).toBeTruthy();
      expect(screen.getByTestId("trip-section-no-location")).toBeTruthy();
      expect(mockList).not.toHaveBeenCalled();
      // The album's own actions stay above the body.
      expect(screen.getByTestId("album-add-photos")).toBeTruthy();
    });

    it("select and remove work on a Trip tile", async () => {
      mockGet.mockResolvedValue(trip());
      mockPlaces.mockResolvedValue(places);
      mockApi.mockResolvedValue({ ok: true, removed: 1 });
      renderScreen();
      await screen.findByTestId("trip-map", HIDDEN);
      await selectFirst();
      await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
      await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/items", { method: "DELETE", body: { workspace_id: "w1", file_ids: ["p1"] } }));
    });

    it("a Trip album's twin rides along on trash", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      mockGet.mockResolvedValue(trip());
      mockPlaces.mockResolvedValue({ ...places, sections: [{ ...places.sections[0], items: [{ ...photo("p1"), live_video_id: "v1" }] }] });
      mockApi.mockRejectedValue(new ApiError("in_home_folder", 409, undefined, undefined, { error: "in_home_folder", file_ids: ["p1"] }));
      renderScreen();
      await screen.findByTestId("trip-map", HIDDEN);
      await selectFirst();
      await act(async () => { fireEvent.press(screen.getByTestId("album-selection-remove")); });
      await waitFor(() => expect(alert).toHaveBeenCalled());
      const buttons = (alert.mock.calls[0] as [string, string, { text: string; onPress?: () => void }[]])[2];
      await act(async () => { buttons[1].onPress?.(); });
      await deleteBoth(alert);
      expect(batchDelete).toHaveBeenCalledWith(["p1", "v1"], "w1");
      alert.mockRestore();
    });

    it("an album row without a kind (older server) opens as a Gallery", async () => {
      renderScreen();
      await waitFor(() => expect(mockList).toHaveBeenCalled());
      expect(await screen.findByTestId("photo-p1")).toBeTruthy();
      expect(mockPlaces).not.toHaveBeenCalled();
      expect(screen.queryByTestId("trip-map", HIDDEN)).toBeNull();
    });

    it.each(["story", "board", "mosaic"])("a %s album falls back to the Gallery grid for now", async (layout) => {
      mockGet.mockResolvedValue(detail({ album: { ...detail().album, layout } }));
      renderScreen();
      expect(await screen.findByTestId("photo-p1")).toBeTruthy();
      expect(mockPlaces).not.toHaveBeenCalled();
    });
  });

  describe("share links", () => {
    // Runs the ⋯ sheet's row straight from its props: a press inside this
    // screen's ActionSheet does not reach the row in the test renderer.
    const pickRow = (view: ReturnType<typeof renderScreen>, label: string) =>
      act(() => { view.UNSAFE_getByType(ActionSheet).props.actions.find((a: { label: string }) => a.label === label).onPress(); });
    const liveLink = { id: "sl_1", live: true, revoked: false, expires_at: null };
    async function headerAfterLoad(view: ReturnType<typeof renderScreen>) {
      await view.findByText("Only you see this album");
      if (mockLinksOn) await waitFor(() => expect(mockLinks).toHaveBeenCalled());
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      return render(<>{mockHeader.right?.() as never}</>);
    }

    it("an owner with the flag on and create_share_links gets Share link and Link activity under ⋯", async () => {
      mockLinksOn = true;
      const view = renderScreen();
      const header = await headerAfterLoad(view);
      fireEvent.press(header.getByTestId("album-more"));
      expect(await view.findByLabelText("Share link…")).toBeTruthy();
      expect(view.getByLabelText("Link activity")).toBeTruthy();
      pickRow(view, "Share link…");
      expect(await view.findByTestId("album-link-sheet-stub")).toBeTruthy();
    });

    it("Link activity opens the activity screen", async () => {
      mockLinksOn = true;
      const view = renderScreen();
      const header = await headerAfterLoad(view);
      fireEvent.press(header.getByTestId("album-more"));
      pickRow(view, "Link activity");
      expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/links/[id]", params: { id: "alb_1" } });
    });

    it("no link rows while the flag is off (the ⋯ holds only Change kind), and the links are never asked for", async () => {
      const view = renderScreen();
      await headerAfterLoad(view);
      expect(view.UNSAFE_getByType(ActionSheet).props.actions.map((a: { label: string }) => a.label)).toEqual(["Change kind"]);
      expect(mockLinks).not.toHaveBeenCalled();
    });

    it("without create_share_links there is no Share link (and no Link activity with no link)", async () => {
      mockLinksOn = true;
      mockPerms.create_share_links = false;
      const view = renderScreen();
      await headerAfterLoad(view);
      expect(view.UNSAFE_getByType(ActionSheet).props.actions.map((a: { label: string }) => a.label)).toEqual(["Change kind"]);
    });

    it("a contributor gets no Share link, but sees Link activity when the album has a link", async () => {
      mockLinksOn = true;
      mockGet.mockResolvedValue(detail({ access: "contributor", members: [{ principal_type: "workspace", principal_id: "w1", role: "contributor" }] }));
      mockLinks.mockResolvedValue([liveLink]);
      const view = renderScreen();
      await view.findByText("Shared");
      await waitFor(() => expect(mockLinks).toHaveBeenCalled());
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      const header = render(<>{mockHeader.right?.() as never}</>);
      fireEvent.press(header.getByTestId("album-more"));
      expect(await view.findByLabelText("Link activity")).toBeTruthy();
      expect(view.queryByLabelText("Share link…")).toBeNull();
    });

    it("a live link shows Shared by link; a link on a trashed folder says it is paused", async () => {
      mockLinksOn = true;
      mockLinks.mockResolvedValue([liveLink]);
      renderScreen();
      expect(await screen.findByText("Shared by link")).toBeTruthy();
      expect(screen.queryByText(/is paused/)).toBeNull();
    });

    it("a trashed home folder pauses the link", async () => {
      mockLinksOn = true;
      mockGet.mockResolvedValue(detail({ home_folder: { id: "d1", state: "trashed", can_upload: false, reason: null } }));
      mockLinks.mockResolvedValue([{ ...liveLink, live: false }]);
      renderScreen();
      expect(await screen.findByText(/Your album link is paused/)).toBeTruthy();
      expect(screen.queryByText("Shared by link")).toBeNull();
    });
  });
});
