import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiRequest } from "@/api";
import { musicListKey, useMusicMutations } from "./hooks";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

const person = (id: string, role: "viewer" | "editor" = "viewer") => ({ principal_type: "user" as const, principal_id: id, role });

describe("saving who can open a list", () => {
  it("puts the list the server stored into the open playlist, so the sheet opened next starts from it", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const open = { list: { id: "l1", title: "Road trip" }, members: [person("ann")], home_folder: null };
    qc.setQueryData(musicListKey("w1", "l1"), open);
    const { result } = renderHook(() => useMusicMutations("w1"), { wrapper });

    mockApi.mockResolvedValueOnce({ ok: true, members: [person("cem", "editor")] });
    await act(async () => { await result.current.setMembers.mutateAsync({ id: "l1", members: [], base: [person("ann")] }); });
    expect(mockApi).toHaveBeenLastCalledWith("/api/music/lists/l1/members", { method: "PUT", body: { workspace_id: "w1", members: [], base: [person("ann")] } });
    expect(qc.getQueryData(musicListKey("w1", "l1"))).toEqual({ ...open, members: [person("cem", "editor")] });
    expect(qc.getQueryState(musicListKey("w1", "l1"))?.isInvalidated).toBe(true);

    // An answer without a list, or a list nobody has open, changes nothing that is shown.
    mockApi.mockResolvedValue({ ok: true });
    await act(async () => { await result.current.setMembers.mutateAsync({ id: "l1", members: [] }); });
    mockApi.mockResolvedValue({ ok: true, members: [] });
    await act(async () => { await result.current.setMembers.mutateAsync({ id: "l2", members: [] }); });
    expect(qc.getQueryData(musicListKey("w1", "l1"))).toMatchObject({ members: [person("cem", "editor")] });
    expect(qc.getQueryData(musicListKey("w1", "l2"))).toBeUndefined();
    qc.clear();
  });
});

describe("moving songs", () => {
  const key = ["music", "w1", "items", "l1"];
  const row = (file_id: string) => ({ file_id, name: `${file_id}.mp3` });
  const shown = (qc: QueryClient) => qc.getQueryData<{ items: { file_id: string }[] }>(key)?.items.map((i) => i.file_id);
  const setup = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    qc.setQueryData(key, { items: ["a", "b", "c"].map(row), hiddenCount: 0 });
    return { qc, ...renderHook(() => useMusicMutations("w1"), { wrapper }) };
  };

  it("shows a move at once, sends the next one after it, and reads the list again only after the last", async () => {
    mockApi.mockReset();
    const answers: Array<() => void> = [];
    mockApi.mockImplementation(() => new Promise((r) => { answers.push(() => r({ ok: true })); }));
    const { qc, result } = setup();
    act(() => { result.current.reorder.mutate({ id: "l1", fileIds: ["b", "a", "c"] }); });
    await waitFor(() => expect(shown(qc)).toEqual(["b", "a", "c"]));
    act(() => { result.current.reorder.mutate({ id: "l1", fileIds: ["b", "c", "a"] }); });
    await waitFor(() => expect(shown(qc)).toEqual(["b", "c", "a"]));
    expect(mockApi).toHaveBeenCalledTimes(1);

    await act(async () => { answers[0]!(); });
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(2));
    expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
    expect(mockApi.mock.calls.map((c) => c[1].body.file_ids)).toEqual([["b", "a", "c"], ["b", "c", "a"]]);

    await act(async () => { answers[1]!(); });
    await waitFor(() => expect(qc.getQueryState(key)?.isInvalidated).toBe(true));
    qc.clear();
  });

  it("a refused move is read again and does not hold up the next one", async () => {
    mockApi.mockReset();
    mockApi.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true });
    const { qc, result } = setup();
    await act(async () => { await result.current.reorder.mutateAsync({ id: "l1", fileIds: ["c", "a", "b"] }).catch(() => {}); });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    await act(async () => { await result.current.reorder.mutateAsync({ id: "l1", fileIds: ["b", "a", "c"] }); });
    expect(mockApi).toHaveBeenCalledTimes(2);
    qc.clear();
  });
});
