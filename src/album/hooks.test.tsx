import { renderHook, act } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useAlbumMutations } from "./hooks";
import { apiRequest } from "@/api";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

const wrapper = ({ children }: { children: ReactNode }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};
const ids = Array.from({ length: 501 }, (_, i) => `f${i}`);

describe("album mutations with more than 500 ids", () => {
  beforeEach(() => { mockApi.mockReset(); mockApi.mockResolvedValue({ ok: true, added: 1, changed: 1, removed: 1 }); });

  it.each([
    ["add", (m: ReturnType<typeof useAlbumMutations>) => m.add.mutateAsync({ albumId: "a", fileIds: ids })],
    ["remove", (m: ReturnType<typeof useAlbumMutations>) => m.remove.mutateAsync({ albumId: "a", fileIds: ids })],
    ["archive", (m: ReturnType<typeof useAlbumMutations>) => m.archive.mutateAsync(ids)],
  ])("%s sends 501 ids as two requests", async (_n, run) => {
    const { result } = renderHook(() => useAlbumMutations("w1"), { wrapper });
    await act(async () => { await run(result.current); });
    expect(mockApi).toHaveBeenCalledTimes(2);
    expect(mockApi.mock.calls[0][1].body.file_ids).toHaveLength(500);
    expect(mockApi.mock.calls[1][1].body.file_ids).toHaveLength(1);
  });
});
