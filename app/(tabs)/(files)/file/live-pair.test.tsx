import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { QueryClientProvider } from "@tanstack/react-query";
import { Alert } from "react-native";
import type { ReactNode } from "react";

/**
 * A photo and a clip that was its video, or became it, while the phone kept
 * what the server had said before. The viewer, the queries and the mutations
 * are the real ones, over a small server that knows where each file is.
 */
jest.mock("expo-video", () => ({
  useVideoPlayer: () => ({ play: jest.fn(), pause: jest.fn(), addListener: () => ({ remove: () => {} }), replaceAsync: async () => {} }),
  VideoView: () => null,
}));

import FileViewerRoute from "./[id]";
import { finishSheetDismissal } from "@/ui/sheetTesting";
import { useViewerList } from "@/viewer/viewerStore";
import { useFileMutations } from "@/files/mutationHooks";
import { markFilesChanged } from "@/files/filesChanged";
import { queryClient } from "@/lib/queryClient";
import { ApiError } from "@/api/errors";

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "f1" }),
  useRouter: () => ({ push: mockPush, back: mockBack }),
  Stack: { Screen: () => null },
}));

/** Where every file is; null is the trash. */
const mockAt: Record<string, string | null> = {};
/** Two photos of one name: whose video it is. */
const mockOwner = { id: "f1" };
const mockNet = { down: false };
const mockGets = jest.fn();
const mockRow = () => ({
  id: "f1", name: "IMG_1.HEIC", size_bytes: 12, mime_type: "image/heic", extension: ".heic",
  created_at: 1700000000, updated_at: 1700000000, current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0,
  live_video_id: mockAt.v1 && mockAt.v1 === mockAt.f1 ? "v1" : null, live_photo_id: null,
  live_video_photo_id: mockAt.v1 && mockAt.v1 === mockAt.f1 ? mockOwner.id : null,
});
jest.mock("@/files/api", () => ({
  getDownloadUrl: jest.fn(async () => "https://r2/x"),
  getWorkspaces: jest.fn(async () => [{ id: "w1", name: "Workspace 1" }]),
  getRegions: jest.fn(async () => ({ regions: [] })),
  getFile: jest.fn(async (id: string) => {
    mockGets(id);
    const { ApiError: E } = jest.requireActual("@/api/errors");
    if (mockNet.down) throw new E("Network request failed", 0);
    if (mockAt[id] === null) throw new E("File not found", 404);
    return mockRow();
  }),
}));
jest.mock("@/files/mutations", () => ({
  ...jest.requireActual("@/files/mutations"),
  moveFile: jest.fn(async (id: string, to: string) => { mockAt[id] = to; return { ok: true }; }),
  trashFile: jest.fn(async (id: string) => { mockAt[id] = null; return { ok: true }; }),
}));
jest.mock("@/offline/read", () => ({
  ...jest.requireActual("@/offline/read"),
  savedCopy: async () => null,
  savedOriginalForExport: async () => null,
}));
jest.mock("@/offline/network", () => ({ useIsOnline: () => null, isOnlineNow: () => null }));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "tok" }));
jest.mock("@/player/controller", () => ({ playFileQueue: jest.fn(), pauseIfPlaying: jest.fn(async () => {}) }));
jest.mock("@/player/useFavourite", () => ({ useFavourite: () => ({ isFav: false, toggle: jest.fn(), busy: false }) }));
const mockToast = jest.fn();
jest.mock("@/ui/toast", () => ({ toast: (...a: unknown[]) => mockToast(...a) }));
jest.mock("@/album/useAlbumEnabled", () => ({ useAlbumEnabled: () => false }));
jest.mock("@/album/hooks", () => ({ useAlbumMutations: () => ({ archive: { mutate: jest.fn() }, unarchive: { mutate: jest.fn() } }) }));
jest.mock("@/album/components/AddToAlbumSheet", () => ({ AddToAlbumSheet: () => null }));
jest.mock("@/cast/native", () => ({ googleCast: () => null }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;

/** So that "read before" and "read after" are never the same millisecond. */
const tick = () => new Promise((r) => setTimeout(r, 3));
/** A listing read now and handed to the viewer. */
const listed = async () => { await tick(); useViewerList.getState().setViewerList([mockRow() as never], "Trip", "archive", Date.now()); };
async function open(settle = true) {
  const view = render(<FileViewerRoute />, { wrapper });
  if (settle) await waitFor(() => expect(queryClient.isFetching({ queryKey: ["file"] })).toBe(0));
  return view;
}
async function press(id: string) {
  await waitFor(() => expect(screen.getByTestId("viewer-action-more")).toBeTruthy());
  fireEvent.press(screen.getByTestId("viewer-action-more"));
  await waitFor(() => expect(screen.getByTestId(id)).toBeTruthy());
  fireEvent.press(screen.getByTestId(id));
  finishSheetDismissal();
  await act(async () => {});
}
const handedOver = () => (mockPush.mock.calls[0]?.[0] as { params: Record<string, string> }).params.twinIds;
/** A change made in the app, away from the viewer. */
async function change(run: (m: ReturnType<typeof useFileMutations>) => Promise<unknown>) {
  await tick();
  const h = renderHook(() => useFileMutations(), { wrapper });
  await act(async () => { await run(h.result.current); });
  h.unmount();
}

let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });
  useViewerList.setState({ changedAt: 0 });
  useViewerList.getState().clearViewerList();
  Object.assign(mockAt, { f1: "home", v1: "home" });
  mockOwner.id = "f1";
  mockNet.down = false;
  alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => {
  alert.mockRestore();
  queryClient.clear();
});

describe("the video was moved away in the app, after the photo had been open", () => {
  beforeEach(async () => {
    await listed();
    (await open()).unmount();
    await change((m) => m.move.mutateAsync({ id: "v1", folderId: "clips" }));
  });

  it("Move leaves the video alone", async () => {
    await listed();
    await open();
    await press("more-move-to-folder");
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(handedOver()).toBeUndefined();
  });

  it("Move to trash does not ask about it, and trashes the photo alone", async () => {
    await listed();
    await open();
    await press("more-move-to-trash");
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(alert).not.toHaveBeenCalled();
    expect(mockAt).toEqual({ f1: null, v1: "clips" });
  });

  it("goes by the new listing while the record is still on its way", async () => {
    await listed();
    await open(false);
    await press("more-move-to-folder");
    expect(handedOver()).toBeUndefined();
  });

  it("without a listing, waits for the record; without an answer, leaves the video alone", async () => {
    useViewerList.getState().clearViewerList();
    mockNet.down = true;
    await open(false);
    await press("more-move-to-folder");
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
    expect(handedOver()).toBeUndefined();
  });
});

it("a video that came later goes along, although the kept record says there was none", async () => {
  mockAt.v1 = null;
  (await open()).unmount();
  // An upload: the listing is read again, the record is not marked.
  mockAt.v1 = "home";
  await listed();
  await open();
  await press("more-move-to-folder");
  expect(handedOver()).toBe("v1");
});

it("the photo still on screen lets go of a video that stayed behind", async () => {
  await listed();
  // Rendered first: the screen under test is the last one rendered.
  const h = renderHook(() => useFileMutations(), { wrapper });
  await open();
  await tick();
  await act(async () => { await h.result.current.move.mutateAsync({ id: "f1", folderId: "trip" }); });
  await press("more-move-to-folder");
  await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
  expect(handedOver()).toBeUndefined();
});

it("an ordinary Live Photo still goes with its video, and asks before the trash", async () => {
  await listed();
  await open();
  await press("more-move-to-folder");
  expect(handedOver()).toBe("v1");
  await press("more-move-to-trash");
  const buttons = alert.mock.calls[0][2] as { text: string; onPress: () => void }[];
  await act(async () => { buttons.find((b) => b.text === "Delete both")!.onPress(); });
  await waitFor(() => expect(mockBack).toHaveBeenCalled());
  expect(mockAt).toEqual({ f1: null, v1: null });
  // The viewer closes; it does not turn into an error on the way out.
  expect(screen.queryByTestId("viewer-reload")).toBeNull();
});

it("a photo that shares another photo's video plays it, and leaves it there", async () => {
  mockOwner.id = "f_other";
  await listed();
  await open();
  expect(screen.getByTestId("live-stage")).toBeTruthy();
  await press("more-move-to-folder");
  expect(handedOver()).toBeUndefined();
  await press("more-move-to-trash");
  expect(alert).not.toHaveBeenCalled();
});

it("marking 500 kept records costs one request, for the one on screen", async () => {
  await listed();
  await open();
  for (let i = 0; i < 500; i++) queryClient.setQueryData(["file", `x${i}`], { ...mockRow(), id: `x${i}` });
  mockGets.mockClear();
  await tick();
  await act(async () => { await markFilesChanged(queryClient); });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(mockGets.mock.calls).toEqual([["f1"]]);
  expect(queryClient.getQueryState(["file", "x7"])?.isInvalidated).toBe(true);
});

it("a move whose answer was lost marks what is kept as well", async () => {
  (await open()).unmount();
  const { moveFile } = jest.requireMock("@/files/mutations") as { moveFile: jest.Mock };
  const lost = async (id: string, to: string) => { mockAt[id] = to; throw new ApiError("Network request failed", 0); };
  moveFile.mockImplementationOnce(lost).mockImplementationOnce(lost);
  await change((m) => m.move.mutateAsync({ id: "v1", folderId: "clips" }).catch(() => {}));
  await waitFor(() => expect(queryClient.getQueryState(["file", "f1"])?.isInvalidated).toBe(true));
});
