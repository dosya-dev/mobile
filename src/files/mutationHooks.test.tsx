import { renderHook, act, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFileMutations } from "./mutationHooks";
import * as mutations from "./mutations";
import { toast } from "@/ui/toast";
import type { FileItem } from "./types";

jest.mock("./mutations");
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));

function wrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("useFileMutations", () => {
  // This file has no global clearAllMocks and several specs share the same
  // auto-mocked module, so a spec that counts calls resets its own mock.
  const trashFolderMock = () => {
    const fn = mutations.trashFolder as jest.Mock;
    fn.mockReset();
    return fn;
  };

  it("keeps calling the folder delete until the server says it has finished", async () => {
    // 202 with complete:false means "budget spent, ask again". Firing it once
    // reported a half-emptied folder as deleted.
    trashFolderMock()
      .mockResolvedValueOnce({ ok: true, permanent: true, complete: false, remaining: 120, files_affected: 100 })
      .mockResolvedValueOnce({ ok: true, permanent: true, complete: false, remaining: 20, files_affected: 100 })
      .mockResolvedValueOnce({ ok: true, permanent: true, complete: true, remaining: 0, files_affected: 20 });
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0}, mutations: { gcTime: 0 } } });
    const { result } = renderHook(() => useFileMutations(), { wrapper: wrapper(qc) });

    let outcome;
    await act(async () => { outcome = await result.current.removeFolder.mutateAsync("fold_1"); });

    expect(mutations.trashFolder).toHaveBeenCalledTimes(3);
    expect(mutations.trashFolder).toHaveBeenCalledWith("fold_1");
    expect(outcome).toEqual({ complete: true, filesAffected: 220, remaining: 0, calls: 3 });
  });

  it("passes an ordinary move-to-trash through in a single call", async () => {
    trashFolderMock().mockResolvedValue({ ok: true });
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0}, mutations: { gcTime: 0 } } });
    const { result } = renderHook(() => useFileMutations(), { wrapper: wrapper(qc) });
    await act(async () => { await result.current.removeFolder.mutateAsync("fold_2"); });
    expect(mutations.trashFolder).toHaveBeenCalledTimes(1);
  });

  it("renames then invalidates the files and library queries, and the kept records", async () => {
    (mutations.renameFile as jest.Mock).mockResolvedValue({ ok: true });
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0}, mutations: { gcTime: 0 } } });
    const spy = jest.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useFileMutations(), { wrapper: wrapper(qc) });
    await act(async () => { await result.current.rename.mutateAsync({ id: "f1", name: "n.txt" }); });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["library"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["file"], refetchType: "none" });
    expect(mutations.renameFile).toHaveBeenCalledWith("f1", "n.txt");
  });

  // mutate() drops the callbacks of a screen that has closed, and the photo's
  // own screen closes as soon as the photo is gone. The video's answer comes
  // after that, so it cannot be left to the screen to say.
  it("says that a Live Photo video could not be deleted, also when the screen has closed", async () => {
    (toast as jest.Mock).mockClear();
    let refuse: (e: Error) => void = () => {};
    (mutations.trashFile as jest.Mock).mockReset()
      .mockResolvedValueOnce({ ok: true })
      .mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
    const { result, unmount } = renderHook(() => useFileMutations(), { wrapper: wrapper(qc) });
    act(() => { result.current.removeWithTwin.mutate({ file: { id: "photo", live_video_id: "video" } as FileItem, withTwin: true }); });
    await waitFor(() => expect(mutations.trashFile).toHaveBeenCalledTimes(2));
    unmount();
    await act(async () => { refuse(new Error("The file is locked")); });
    await waitFor(() => expect((toast as jest.Mock).mock.calls).toEqual([["Photo moved to Trash, but its video could not be deleted", "error"]]));
  });
});
