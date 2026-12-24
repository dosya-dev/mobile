import { Alert } from "react-native";
import { act, renderHook } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { batchDelete } from "@/files/mutations";
import { toast } from "@/ui/toast";
import { InHomeFolderError } from "./api";
import { useRemoveFromAlbum } from "./useRemoveFromAlbum";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/files/mutations", () => ({ batchDelete: jest.fn() }));
// The server's answer for photos that live in the album's own folder.
jest.mock("./hooks", () => ({
  useAlbumMutations: () => ({
    remove: {
      mutate: (v: { fileIds: string[] }, o: { onError: (e: Error) => void }) => {
        const { InHomeFolderError: Refusal } = jest.requireActual("./api") as { InHomeFolderError: typeof InHomeFolderError };
        o.onError(new Refusal(v.fileIds));
      },
    },
  }),
}));

const mockBatch = batchDelete as unknown as jest.Mock;

/** Removes photos that live in the album's folder and picks "Move to trash" in the question. */
async function removeAndTrash(ids = ["p1", "p2"]) {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useRemoveFromAlbum("w1", "alb_1"), { wrapper });
  act(() => result.current(ids));
  const buttons = (alert.mock.calls[0] as [string, string, { style?: string; onPress?: () => void }[]])[2];
  await act(async () => { buttons.find((b) => b.style === "destructive")?.onPress?.(); });
  alert.mockRestore();
  expect(mockBatch.mock.calls.flatMap((c) => c[0] as string[])).toEqual(ids);
}

describe("useRemoveFromAlbum: the videos of Live Photos", () => {
  beforeEach(() => jest.clearAllMocks());

  /** Move to trash in the first question; the buttons of the second, if there is one. */
  async function askedAbout(ids: string[], rows: { id: string; live_video_id?: string | null; live_video_photo_id?: string | null }[], answer: object = { ok: true }) {
    mockBatch.mockResolvedValue(answer);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useRemoveFromAlbum("w1", "alb_1", () => rows), { wrapper });
    act(() => result.current(ids));
    const first = (alert.mock.calls[0] as unknown as [string, string, { style?: string; onPress?: () => void }[]])[2];
    await act(async () => { first.find((b) => b.style === "destructive")?.onPress?.(); });
    const second = alert.mock.calls[1] as unknown as [string, string, { text: string; onPress?: () => void }[]] | undefined;
    alert.mockRestore();
    return { second, press: async (text: string) => act(async () => { second![2].find((b) => b.text === text)!.onPress!(); }) };
  }
  const sent = () => mockBatch.mock.calls.flatMap((c) => c[0] as string[]);
  const LIVE = [{ id: "p1", live_video_id: "v1" }, { id: "p2", live_video_id: "v2" }, { id: "p3" }];

  it("one photo: asks what the file list asks, and deletes nothing before the answer", async () => {
    const { second, press } = await askedAbout(["p1"], LIVE);
    expect(sent()).toEqual([]);
    expect(second!.slice(0, 2)).toEqual(["Delete photo?", "Also delete its Live Photo video?"]);
    expect(second![2].map((b) => b.text)).toEqual(["Keep video", "Delete both", "Cancel"]);
    await press("Keep video");
    expect(sent()).toEqual(["p1"]);
  });

  it("several photos: says how many videos, and takes them along only when told to", async () => {
    const { second, press } = await askedAbout(["p1", "p2", "p3"], LIVE);
    expect(sent()).toEqual([]);
    expect(second!.slice(0, 2)).toEqual(["Live Photo video", "2 videos"]);
    await press("Move to trash");
    expect(sent()).toEqual(["p1", "p2", "p3", "v1", "v2"]);
  });

  it("counts the photos, not their videos, and does not mind a video that was in the trash before", async () => {
    const { press } = await askedAbout(["p1", "p3"], LIVE, { ok: true, deleted: 2, deleted_ids: ["p1", "p3"], already_trashed: 1 });
    await press("Move to trash");
    expect(sent()).toEqual(["p1", "p3", "v1"]);
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved to trash"]]);
  });

  it("says how many photos went, whatever happened to the videos", async () => {
    const { press } = await askedAbout(["p1", "p2"], LIVE, { ok: true, deleted: 3, deleted_ids: ["p1", "v1", "v2"] });
    await press("Move to trash");
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved 1 of 2 to trash"]]);
  });

  it("asks nothing when no photo has a video of its own", async () => {
    const { second } = await askedAbout(["p1", "p3"], [{ id: "p1", live_video_id: "v1", live_video_photo_id: "other" }, { id: "p3" }]);
    expect(second).toBeUndefined();
    expect(sent()).toEqual(["p1", "p3"]);
  });
});

describe("useRemoveFromAlbum: move to trash", () => {
  beforeEach(() => jest.clearAllMocks());

  it("says moved when every photo went", async () => {
    mockBatch.mockResolvedValue({ ok: true, deleted: 2 });
    await removeAndTrash();
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved to trash"]]);
  });

  it("says how many went when some did not", async () => {
    mockBatch.mockResolvedValue({ ok: true, deleted: 1 });
    await removeAndTrash();
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved 1 of 2 to trash"]]);
  });

  it("says how many went when a later request fails", async () => {
    mockBatch.mockResolvedValueOnce({ ok: true, deleted: 500 }).mockRejectedValueOnce(new Error("No connection"));
    await removeAndTrash(Array.from({ length: 501 }, (_, i) => `p${i}`));
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved 500 of 501 to trash"]]);
  });

  it("says why when nothing went", async () => {
    mockBatch.mockRejectedValue(new Error("This file is locked and cannot be deleted"));
    await removeAndTrash();
    expect((toast as jest.Mock).mock.calls).toEqual([["This file is locked and cannot be deleted", "error"]]);
  });

  it("never says moved when the server moved nothing", async () => {
    mockBatch.mockResolvedValue({ ok: true, deleted: 0 });
    await removeAndTrash();
    expect((toast as jest.Mock).mock.calls).toEqual([["Could not move those to trash", "error"]]);
  });
});
