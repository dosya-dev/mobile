jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
jest.mock("expo-network", () => ({
  getNetworkStateAsync: jest.fn(async () => ({ type: "WIFI", isConnected: true })),
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
  NetworkStateType: { WIFI: "WIFI", CELLULAR: "CELLULAR", ETHERNET: "ETHERNET" },
}));
jest.mock("@/lib/keychain", () => ({ getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} }));
jest.mock("@/vault/engine", () => ({ createVaultEngine: () => ({}) }));
jest.mock("@/auth/authStore", () => ({ useAuthStore: { getState: () => ({ user: { id: "u1" } }) } }));

import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as FS from "expo-file-system";
import { createMemoryVaultOps } from "@/test-support/memoryVaultOps";
import { tinyCitiesBin } from "@/test-support/vaultAlbumFixtures";
import { useVault } from "../store";
import type { VaultEngine } from "../engine";
import { vaultAlbumUploaded } from "./uploadHook";
import { __resetPlaceIndex } from "./places";
import {
  __resetVaultAlbumHooks, useVaultAlbum, useVaultAlbumMutations, useVaultAlbums, useVaultAlbumSession, useVaultAlbumUploads,
  useVaultBackfill, useVaultCanWrite, useVaultIndex, useVaultThumbUri, useVaultTrips, vaultAlbumContext,
} from "./hooks";

const files = (FS as unknown as { __files: Map<string, Uint8Array> }).__files;
const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });

let mem: ReturnType<typeof createMemoryVaultOps>;
function wrapper(qc: QueryClient) {
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return Wrapper;
}

function openSpace(writable = true) {
  mem = createMemoryVaultOps({ writable });
  const engine = {
    albumOps: () => mem.ops,
    downloadFileTo: async (_f: string, id: string, sink: (b: Uint8Array, i: number) => Promise<void>) => { await sink(new Uint8Array([id.length]), 0); return { totalSize: 1 }; },
    lock: () => {},
  } as unknown as VaultEngine;
  useVault.getState().__setEngine(engine);
  useVault.setState({ status: "unlocked", activeSpaceId: "ws-1", spaces: [{ id: "ws-1", name: "S", selfFounded: true, globalWorkspaceId: "gw-1", shared: false }] });
}

beforeEach(() => {
  files.clear();
  __resetVaultAlbumHooks();
  __resetPlaceIndex();
  openSpace();
});

describe("Vault album hooks", () => {
  it("creates an album, lists it and reads it back", async () => {
    const qc = makeClient();
    const { result } = renderHook(() => ({ m: useVaultAlbumMutations("ws-1"), list: useVaultAlbums("ws-1") }), { wrapper: wrapper(qc) });
    await waitFor(() => expect(result.current.list.data).toEqual([]));
    let id = "";
    await act(async () => { id = (await result.current.m.create.mutateAsync({ title: "Lisbon", layout: "story" })).id; });
    await waitFor(() => expect(result.current.list.data?.map((a) => a.title)).toEqual(["Lisbon"]));
    await act(async () => { await result.current.m.mutate.mutateAsync({ albumId: id, op: { type: "rename", title: "Porto" } }); });
    const one = renderHook(() => useVaultAlbum("ws-1", id), { wrapper: wrapper(qc) });
    await waitFor(() => expect(one.result.current.data?.title).toBe("Porto"));
    await act(async () => { await result.current.m.remove.mutateAsync(id); });
    await waitFor(() => expect(result.current.list.data).toEqual([]));
  });

  it("decrypts a thumbnail into the Vault cache and shows it by file uri; no thumb is null", async () => {
    const c = vaultAlbumContext("ws-1")!;
    const name = await c.store.putThumb("f1", "0123456789abcdef", new Uint8Array([5, 6]), "webp");
    const qc = makeClient();
    const { result } = renderHook(() => ({ a: useVaultThumbUri("ws-1", name), b: useVaultThumbUri("ws-1", "f2-0123456789abcdef.webp"), c: useVaultThumbUri("ws-1", null) }), { wrapper: wrapper(qc) });
    await waitFor(() => expect(result.current.a.data).toBe(`file:///cache/vault/album-thumbs/ws-1/${name.replace("/", "_")}`));
    expect(Array.from(files.get(result.current.a.data!)!)).toEqual([5, 6]);
    await waitFor(() => expect(result.current.b.data).toBeNull());
    expect(result.current.c.fetchStatus).toBe("idle");
  });

  it("a lock drops the store and removes every vault-album query", async () => {
    const qc = makeClient();
    const { result } = renderHook(() => { useVaultAlbumSession(); return useVaultIndex("ws-1"); }, { wrapper: wrapper(qc) });
    await waitFor(() => expect(result.current.data).toEqual([]));
    const before = vaultAlbumContext("ws-1");
    act(() => { useVault.setState({ status: "locked", activeSpaceId: null }); });
    // Observers may re-create an empty query, but nothing decrypted is left in memory.
    expect(qc.getQueryCache().findAll({ queryKey: ["vault-album"] }).filter((q) => q.state.data !== undefined)).toEqual([]);
    expect(vaultAlbumContext("ws-1")).toBeNull();
    act(() => { useVault.setState({ status: "unlocked", activeSpaceId: "ws-1" }); });
    expect(vaultAlbumContext("ws-1")).not.toBe(before);
  });

  it("canWrite follows the ops", () => {
    const qc = makeClient();
    expect(renderHook(() => useVaultCanWrite("ws-1"), { wrapper: wrapper(qc) }).result.current).toBe(true);
    __resetVaultAlbumHooks();
    openSpace(false);
    expect(renderHook(() => useVaultCanWrite("ws-1"), { wrapper: wrapper(qc) }).result.current).toBe(false);
    expect(renderHook(() => useVaultCanWrite("ws-other"), { wrapper: wrapper(qc) }).result.current).toBe(false);
  });

  it("works out trips on the phone from entries with coordinates, fetching only cities.bin", async () => {
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => '"e1"' }, arrayBuffer: async () => tinyCitiesBin().slice().buffer }));
    const realFetch = global.fetch;
    global.fetch = fetchMock as never;
    try {
      const entries = [
        { fileId: "a", folderId: "root", ref: "r", taken_at: Date.UTC(2026, 6, 12) / 1000, lat: 38.72, lng: -9.14, w: 1, h: 1, kind: "image" as const, thumb: null },
        { fileId: "b", folderId: "root", ref: "r", taken_at: Date.UTC(2026, 6, 13) / 1000, lat: 41.15, lng: -8.62, w: 1, h: 1, kind: "image" as const, thumb: null },
        { fileId: "c", folderId: "root", ref: "r", taken_at: Date.UTC(2026, 6, 14) / 1000, w: 1, h: 1, kind: "image" as const, thumb: null },
      ];
      const qc = makeClient();
      const { result } = renderHook(() => useVaultTrips(entries), { wrapper: wrapper(qc) });
      await waitFor(() => expect(result.current.trips).toHaveLength(1));
      expect(result.current.trips[0]).toMatchObject({ title_places: ["Lisbon", "Porto"], count: 2 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((fetchMock.mock.calls[0] as unknown[])[0]).toMatch(/\/api\/places\/cities\.bin$/);
      // No coordinates: no request at all.
      renderHook(() => useVaultTrips([entries[2]]), { wrapper: wrapper(makeClient()) });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = realFetch;
    }
  });

  it("starts the backfill once per open and reports progress; never for a read-only member", async () => {
    mem.addFile("root", "p1", "a.jpg");
    mem.addFile("root", "p2", "b.png");
    const qc = makeClient();
    const { result, rerender } = renderHook(() => useVaultBackfill("ws-1", true), { wrapper: wrapper(qc) });
    await waitFor(() => expect(result.current.running).toBe(true));
    await waitFor(() => expect(result.current.running).toBe(false));
    const c = vaultAlbumContext("ws-1")!;
    expect((await c.store.readIndex()).map((e) => e.fileId).sort()).toEqual(["p1", "p2"]);
    // Every decrypted original was deleted after its thumbnail.
    expect([...files.keys()].filter((k) => k.includes("album-src"))).toEqual([]);
    const uploads = mem.calls.filter((x) => x.startsWith("upload:")).length;
    rerender({});
    await new Promise((r) => setTimeout(r, 0));
    expect(mem.calls.filter((x) => x.startsWith("upload:")).length).toBe(uploads);

    __resetVaultAlbumHooks();
    openSpace(false);
    mem.addFile("root", "p3", "c.jpg");
    const ro = renderHook(() => useVaultBackfill("ws-1", true), { wrapper: wrapper(makeClient()) });
    await new Promise((r) => setTimeout(r, 0));
    expect(ro.result.current.running).toBe(false);
    expect(mem.calls).toEqual([]);
  });

  it("does not start the backfill when the flag is off", async () => {
    mem.addFile("root", "p1", "a.jpg");
    renderHook(() => useVaultBackfill("ws-1", false), { wrapper: wrapper(makeClient()) });
    await new Promise((r) => setTimeout(r, 0));
    expect(mem.calls).toEqual([]);
  });

  it("indexes an uploaded photo from a copy taken at once, then deletes the copy", async () => {
    mem.addFile("root", "up1", "IMG_1.jpg");
    files.set("file:///cache/picker/IMG_1.jpg", new Uint8Array([1, 2, 3]));
    const qc = makeClient();
    renderHook(() => useVaultAlbumUploads("ws-1", true), { wrapper: wrapper(qc) });
    vaultAlbumUploaded({ spaceId: "ws-1", fileId: "up1", folderId: "root", name: "IMG_1.jpg", fileUri: "file:///cache/picker/IMG_1.jpg" });
    // The screen deletes the picker's copy right away; ours is already taken.
    files.delete("file:///cache/picker/IMG_1.jpg");
    const c = vaultAlbumContext("ws-1")!;
    await waitFor(async () => expect((await c.store.readIndex()).map((e) => e.fileId)).toEqual(["up1"]));
    await waitFor(() => expect([...files.keys()].filter((k) => k.includes("album-upload"))).toEqual([]));
  });

  it("ignores uploads while the flag is off", async () => {
    mem.addFile("root", "up1", "IMG_1.jpg");
    files.set("file:///cache/picker/IMG_1.jpg", new Uint8Array([1]));
    renderHook(() => useVaultAlbumUploads("ws-1", false), { wrapper: wrapper(makeClient()) });
    vaultAlbumUploaded({ spaceId: "ws-1", fileId: "up1", folderId: "root", name: "IMG_1.jpg", fileUri: "file:///cache/picker/IMG_1.jpg" });
    await new Promise((r) => setTimeout(r, 0));
    expect(mem.calls).toEqual([]);
  });
});
