jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn(), addNetworkStateListener: jest.fn(), NetworkStateType: { WIFI: "WIFI", CELLULAR: "CELLULAR", ETHERNET: "ETHERNET" } }));

import { createMemoryVaultOps } from "@/test-support/memoryVaultOps";
import { ALBUM_SYS_PHOTOS, ALBUM_SYS_THUMBS } from "./format.generated";
import { createVaultAlbumStore } from "./store.generated";
import { indexUploadedPhoto, runBackfill, type BackfillGate, type BackfillHold, type MakeThumb } from "./backfill";

const meta = { takenAt: 1_690_000_000, lat: 38.72, lng: -9.14, width: 4000, height: 3000, orientation: 1 };
const okThumb: MakeThumb = async () => ({ meta, thumb: { bytes: new Uint8Array([7, 7]), ext: "webp" } });

function gate(initial: BackfillHold | null = null) {
  let held: BackfillHold | null = initial;
  const fns = new Set<() => void>();
  const g: BackfillGate & { set(h: BackfillHold | null): void } = {
    held: () => held,
    subscribe(fn) { fns.add(fn); return () => fns.delete(fn); },
    set(h) { held = h; for (const fn of [...fns]) fn(); },
  };
  return g;
}

function setup(photos: number, writable = true) {
  const mem = createMemoryVaultOps({ writable });
  for (let i = 0; i < photos; i++) mem.addFile("root", `p${String(i).padStart(4, "0")}`, `IMG_${i}.jpg`, 1_700_000_000_000 + i * 1000);
  mem.addFile("root", "doc", "notes.txt");
  let id = 0;
  const store = createVaultAlbumStore(mem.ops, { now: () => 1_700_000_000_000, newId: () => `n${++id}` });
  return { mem, store };
}

const fetched: string[] = [];
const fetchFile = async (f: { fileId: string }) => { fetched.push(f.fileId); return `file:///cache/vault/ws/${f.fileId}.jpg`; };

describe("runBackfill (mobile)", () => {
  beforeEach(() => { fetched.length = 0; });

  it("indexes 120 photos in 3 batches and reports progress up to 120/120", async () => {
    const { mem, store } = setup(120);
    const addSpy = jest.spyOn(store, "addIndexEntries");
    const progress: [number, number][] = [];
    const discarded: string[] = [];
    const r = await runBackfill(store, mem.ops, {
      signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb,
      onProgress: (d, t) => progress.push([d, t]), discard: (u) => discarded.push(u),
    });
    expect(r.indexed).toBe(120);
    expect(addSpy.mock.calls.map((c) => c[0].length)).toEqual([50, 50, 20]);
    expect(progress[0]).toEqual([0, 120]);
    expect(progress[progress.length - 1]).toEqual([120, 120]);
    expect(discarded).toHaveLength(120);
    const index = await store.readIndex();
    expect(index).toHaveLength(120);
    expect(index[0]).toMatchObject({ taken_at: 1_690_000_000, lat: 38.72, lng: -9.14, w: 4000, h: 3000, kind: "image" });
    expect(fetched).not.toContain("doc");
  });

  it("stops at 200 photos a session, newest first", async () => {
    const { mem, store } = setup(230);
    const r = await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    expect(r.indexed).toBe(200);
    expect(fetched[0]).toBe("p0229");
    expect(fetched).not.toContain("p0000");
  });

  it("a photo the phone cannot decode still gets an entry with thumb null and the upload time", async () => {
    const { mem, store } = setup(1);
    await runBackfill(store, mem.ops, {
      signal: new AbortController().signal, gate: gate(), fetchFile,
      makeThumb: async () => ({ meta: { takenAt: null, lat: null, lng: null, width: null, height: null, orientation: null }, thumb: null }),
    });
    const [e] = await store.readIndex();
    expect(e).toMatchObject({ fileId: "p0000", thumb: null, taken_at: 1_700_000_000, w: 0, h: 0 });
    expect(e).not.toHaveProperty("lat");
    // Planned again? No: its ref matches, so a second run does nothing.
    fetched.length = 0;
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    expect(fetched).toEqual([]);
  });

  it("re-picks entries whose thumbnail shard went missing, or whose key a reader found gone (thumbNames self-heal)", async () => {
    const { mem, store } = setup(2);
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    const thumbs = mem.folders.get(ALBUM_SYS_THUMBS.id)!;
    expect([...thumbs.values()].map((t) => t.name)).toEqual(["thumbs-0.bin"]);
    // The shard is gone: both photos are made again.
    thumbs.clear();
    fetched.length = 0;
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    expect(fetched.sort()).toEqual(["p0000", "p0001"]);
    const index = await store.readIndex();
    for (const e of index) expect(await store.readThumb(e.thumb!)).toEqual(new Uint8Array([7, 7]));

    // A reader that finds a key missing from its shard marks it; the next run re-makes just that one.
    const lost = index.find((e) => e.fileId === "p0001")!;
    await store.addIndexEntries([{ ...lost, thumb: lost.thumb!.replace("p0001-", "p0001x-") }]);
    expect(await store.readThumb(lost.thumb!.replace("p0001-", "p0001x-"))).toBeNull();
    fetched.length = 0;
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    expect(fetched).toEqual(["p0001"]);
  });

  it("packs each batch's thumbnails with one putThumbs call", async () => {
    const { mem, store } = setup(120);
    const putSpy = jest.spyOn(store, "putThumbs");
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    expect(putSpy.mock.calls.map((c) => c[0].length)).toEqual([50, 50, 20]);
    expect(mem.folders.get(ALBUM_SYS_THUMBS.id)!.size).toBe(1);
  });

  it("a thumbnail that cannot be stored leaves its photo unindexed (retried next session); thumb null is for undecodable photos only", async () => {
    const { mem, store } = setup(2);
    const decodeFails: MakeThumb = async (uri) => (uri.includes("p0001")
      ? { meta: { takenAt: null, lat: null, lng: null, width: null, height: null, orientation: null }, thumb: null }
      : okThumb(uri));
    const put = jest.spyOn(store, "putThumbs").mockRejectedValueOnce(new Error("network"));
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: decodeFails });
    expect((await store.readIndex()).map((e) => [e.fileId, e.thumb])).toEqual([["p0001", null]]);
    put.mockRestore();
    fetched.length = 0;
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: decodeFails });
    expect(fetched).toEqual(["p0000"]);
    expect((await store.readIndex()).find((e) => e.fileId === "p0000")!.thumb).toMatch(/^0\/p0000-/);
  });

  it("pauses on mobile data (reporting 'wifi') and in the background, and resumes on Wi-Fi in front", async () => {
    const { mem, store } = setup(3);
    const g = gate("wifi");
    const paused: ("wifi" | null)[] = [];
    const run = runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: g, fetchFile, makeThumb: okThumb, onPause: (p) => paused.push(p) });
    await new Promise((r) => setTimeout(r, 0));
    expect(paused).toEqual(["wifi"]);
    expect(mem.calls).toEqual([]);
    g.set("background");
    await new Promise((r) => setTimeout(r, 0));
    expect(paused).toEqual(["wifi", null]);
    expect(mem.calls).toEqual([]);
    g.set(null);
    expect((await run).indexed).toBe(3);
  });

  it("pauses between photos when the phone leaves Wi-Fi mid-run", async () => {
    const { mem, store } = setup(3);
    const g = gate();
    const paused: ("wifi" | null)[] = [];
    let first = true;
    const run = runBackfill(store, mem.ops, {
      signal: new AbortController().signal, gate: g, makeThumb: okThumb, onPause: (p) => paused.push(p),
      fetchFile: async (f) => { if (first) { first = false; g.set("wifi"); } fetched.push(f.fileId); return "file:///x.jpg"; },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toHaveLength(1);
    expect(paused).toEqual(["wifi"]);
    g.set(null);
    expect((await run).indexed).toBe(3);
    expect(paused).toEqual(["wifi", null]);
  });

  it("is a no-op for a member who cannot write: not one call", async () => {
    const { mem, store } = setup(5, false);
    const r = await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), fetchFile, makeThumb: okThumb });
    expect(r.indexed).toBe(0);
    expect(mem.calls).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it("stops on abort, keeping the photos it finished", async () => {
    const { mem, store } = setup(10);
    const ac = new AbortController();
    let n = 0;
    await runBackfill(store, mem.ops, {
      signal: ac.signal, gate: gate(), makeThumb: okThumb,
      fetchFile: async () => { if (++n === 3) ac.abort(); return "file:///x.jpg"; },
    });
    expect(n).toBe(3);
  });

  it("an aborted wait for Wi-Fi resolves without a single call", async () => {
    const { mem, store } = setup(3);
    const ac = new AbortController();
    const run = runBackfill(store, mem.ops, { signal: ac.signal, gate: gate("wifi"), fetchFile, makeThumb: okThumb });
    ac.abort();
    expect(await run).toEqual({ indexed: 0 });
    expect(mem.calls).toEqual([]);
  });

  it("a file that could not be fetched gets no entry, so the next session tries it again", async () => {
    const { mem, store } = setup(2);
    await runBackfill(store, mem.ops, { signal: new AbortController().signal, gate: gate(), makeThumb: okThumb, fetchFile: async (f) => (f.fileId === "p0001" ? null : "file:///x.jpg") });
    expect((await store.readIndex()).map((e) => e.fileId)).toEqual(["p0000"]);
  });
});

describe("indexUploadedPhoto", () => {
  it("indexes a just-uploaded image with its ref and a thumbnail", async () => {
    const { mem, store } = setup(1);
    expect(await indexUploadedPhoto(store, mem.ops, { fileId: "p0000", folderId: "root", name: "IMG_0.jpg", uri: "file:///copy.jpg" }, { makeThumb: okThumb })).toBe(true);
    const [e] = await store.readIndex();
    expect(e).toMatchObject({ fileId: "p0000", folderId: "root", thumb: expect.stringMatching(/^0\/p0000-[0-9a-f]{16}\.webp$/) });
    expect(mem.folders.get(ALBUM_SYS_PHOTOS.id)?.size).toBe(1);
  });

  it("lists fresh, so a file uploaded after a snapshot was opened is still found", async () => {
    const { mem, store } = setup(1);
    const stale = { ...mem.ops, list: async (id: string, o?: { fresh?: boolean }) => (o?.fresh ? mem.ops.list(id) : []) };
    expect(await indexUploadedPhoto(store, stale, { fileId: "p0000", folderId: "root", name: "IMG_0.jpg", uri: "file:///copy.jpg" }, { makeThumb: okThumb })).toBe(true);
    expect((await store.readIndex()).map((e) => e.fileId)).toEqual(["p0000"]);
  });

  it("skips non-images, read-only members and files that are not there", async () => {
    const { mem, store } = setup(1);
    expect(await indexUploadedPhoto(store, mem.ops, { fileId: "doc", folderId: "root", name: "notes.txt", uri: "u" }, { makeThumb: okThumb })).toBe(false);
    expect(await indexUploadedPhoto(store, mem.ops, { fileId: "nope", folderId: "root", name: "x.jpg", uri: "u" }, { makeThumb: okThumb })).toBe(false);
    mem.state.writable = false;
    expect(await indexUploadedPhoto(store, mem.ops, { fileId: "p0000", folderId: "root", name: "IMG_0.jpg", uri: "u" }, { makeThumb: okThumb })).toBe(false);
    expect(mem.mutating()).toEqual([]);
  });

  it("a thumbnail that cannot be stored indexes nothing, so the backfill makes it later", async () => {
    const { mem, store } = setup(1);
    jest.spyOn(store, "putThumbs").mockRejectedValueOnce(new Error("network"));
    expect(await indexUploadedPhoto(store, mem.ops, { fileId: "p0000", folderId: "root", name: "IMG_0.jpg", uri: "file:///copy.jpg" }, { makeThumb: okThumb })).toBe(false);
    expect(await store.readIndex()).toEqual([]);
  });
});
