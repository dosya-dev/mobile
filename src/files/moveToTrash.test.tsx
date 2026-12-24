import { act, renderHook } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useFileMutations } from "./mutationHooks";
import { deleteFile, deleteFolder } from "./mutations";
import type { FileItem } from "./types";

jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));

// The server's rule: the first DELETE moves an item to the trash, and one on an
// item that is already there erases it, unless the request says trash_only.
let state: Record<string, "live" | "trashed" | "erased">;
beforeEach(() => {
  state = { photo: "live", video: "live", folder: "live" };
  (globalThis as { fetch: unknown }).fetch = jest.fn(async (url: string, init: { method: string }) => {
    expect(init.method).toBe("DELETE");
    const { pathname, searchParams } = new URL(url);
    const id = pathname.split("/").pop() as string;
    let body: Record<string, unknown> = { ok: true, permanent: false };
    if (state[id] === "live") state[id] = "trashed";
    else if (searchParams.get("trash_only") === "1") body = { ok: true, already_trashed: true };
    else { state[id] = "erased"; body = { ok: true, permanent: true, complete: true, remaining: 0 }; }
    return { status: 200, ok: true, headers: new Headers(), json: async () => body };
  });
});

function mutations() {
  const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(() => useFileMutations(), { wrapper }).result;
}

describe("move to trash", () => {
  it("leaves a file in the trash, however often it is asked", async () => {
    const m = mutations();
    await act(async () => { await m.current.remove.mutateAsync("photo"); });
    await act(async () => { await m.current.remove.mutateAsync("photo"); });
    expect(state.photo).toBe("trashed");
  });

  it("leaves a Live Photo and its video in the trash when another device was first", async () => {
    state = { ...state, photo: "trashed", video: "trashed" };
    const m = mutations();
    const file = { id: "photo", live_video_id: "video" } as FileItem;
    await act(async () => { await expect(m.current.removeWithTwin.mutateAsync({ file, withTwin: true })).resolves.toEqual({ twinDeleted: true }); });
    expect(state).toEqual({ photo: "trashed", video: "trashed", folder: "live" });
  });

  it("leaves a folder in the trash, however often it is asked", async () => {
    const m = mutations();
    await act(async () => { await m.current.removeFolder.mutateAsync("folder"); });
    await act(async () => { await expect(m.current.removeFolder.mutateAsync("folder")).resolves.toMatchObject({ complete: true, filesAffected: 0 }); });
    expect(state.folder).toBe("trashed");
  });

  it("still erases from the trash screen, where that is what was asked", async () => {
    state = { ...state, photo: "trashed", folder: "trashed" };
    await deleteFile("photo");
    await deleteFolder("folder");
    expect(state).toEqual({ photo: "erased", video: "live", folder: "erased" });
  });
});
