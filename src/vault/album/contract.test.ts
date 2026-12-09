/**
 * Two promises of the Vault album on mobile (B3):
 *  - the request log: a whole session (create, add, caption, backfill, trips)
 *    sends exactly one request of its own, GET /api/places/cities.bin, and no
 *    request carries a title, a file id or a coordinate;
 *  - Hermes: the shared code runs with TextDecoder/TextEncoder and
 *    Intl.RelativeTimeFormat/DisplayNames gone.
 */
jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn(), addNetworkStateListener: jest.fn(), NetworkStateType: { WIFI: "WIFI" } }));

import { createMemoryVaultOps } from "@/test-support/memoryVaultOps";
import { tinyCitiesBin } from "@/test-support/vaultAlbumFixtures";
import { deviceTrips } from "@/lib/placesCore.generated";
import { createVaultAlbumStore } from "./store.generated";
import { runBackfill } from "./backfill";
import { loadPlaceIndex, __resetPlaceIndex } from "./places";

describe("request log contract", () => {
  it("a full session issues only GET /api/places/cities.bin, carrying nothing about the photos", async () => {
    const realFetch = global.fetch;
    const log: { url: string; init: unknown }[] = [];
    global.fetch = jest.fn(async (url: string, init?: unknown) => {
      log.push({ url: String(url), init });
      return { ok: true, status: 200, headers: { get: () => '"v1"' }, arrayBuffer: async () => tinyCitiesBin().slice().buffer };
    }) as never;
    __resetPlaceIndex();
    try {
      const mem = createMemoryVaultOps();
      mem.addFile("root", "photo-secret-id", "IMG_1.jpg");
      const store = createVaultAlbumStore(mem.ops, { now: () => 1_700_000_000_000, newId: () => "fixed" });
      const album = await store.createAlbum({ title: "Secret Holiday", layout: "story" });
      await store.mutateAlbum(album.id, { type: "add", fileIds: ["photo-secret-id"] });
      await store.mutateAlbum(album.id, { type: "caption", day: "2026-07-12", text: "Private words" });
      await runBackfill(store, mem.ops, {
        signal: new AbortController().signal,
        gate: { held: () => null, subscribe: () => () => {} },
        fetchFile: async () => "file:///cache/vault/x.jpg",
        makeThumb: async () => ({ meta: { takenAt: 1_783_000_000, lat: 38.7123, lng: -9.1456, width: 1, height: 1, orientation: 1 }, thumb: null }),
        discard: () => {},
      });
      const index = await store.readIndex();
      const trips = deviceTrips(index.map((e) => ({ id: e.fileId, taken_at: e.taken_at, lat: e.lat!, lng: e.lng! })), await loadPlaceIndex());
      expect(trips[0]?.title_places).toEqual(["Lisbon"]);

      expect(log).toHaveLength(1);
      expect(log[0]!.url).toMatch(/^https?:\/\/[^?#]+\/api\/places\/cities\.bin$/);
      const wire = JSON.stringify(log);
      for (const secret of ["Secret Holiday", "Private words", "photo-secret-id", "38.71", "-9.14", "lat", "lng"]) expect(wire).not.toContain(secret);
      expect((log[0]!.init as { body?: unknown }).body).toBeUndefined();
    } finally {
      global.fetch = realFetch;
    }
  });
});

describe("Hermes: no TextDecoder / TextEncoder / Intl.RelativeTimeFormat / Intl.DisplayNames", () => {
  it("the shared format, EXIF, store and places code all run without them", async () => {
    const g = globalThis as Record<string, unknown>;
    const intl = Intl as unknown as Record<string, unknown>;
    const saved = { TextDecoder: g.TextDecoder, TextEncoder: g.TextEncoder, RTF: intl.RelativeTimeFormat, DN: intl.DisplayNames };
    delete g.TextDecoder;
    delete g.TextEncoder;
    delete intl.RelativeTimeFormat;
    delete intl.DisplayNames;
    try {
      let mods: Record<string, Record<string, (...a: never[]) => unknown>> = {};
      jest.isolateModules(() => {
        mods = {
          format: require("./format.generated"),
          exif: require("./exif.generated"),
          store: require("./store.generated"),
          places: require("@/lib/placesCore.generated"),
          fixtures: require("@/test-support/vaultAlbumFixtures"),
          mem: require("@/test-support/memoryVaultOps"),
        };
      });
      const f = mods.format as unknown as typeof import("./format.generated");
      const s = "Üsküdar 東京 😀";
      expect(f.utf8Decode(f.utf8Encode(s))).toBe(s);
      const a = f.newAlbum({ id: "al_1", title: "Üsküdar", layout: "gallery", me: "u", now: 1 });
      expect(f.parseAlbum(f.encodeAlbum(a))?.title).toBe("Üsküdar");
      expect((mods.exif as unknown as typeof import("./exif.generated")).readPhotoMeta(new Uint8Array([1, 2, 3])).takenAt).toBeNull();
      const p = mods.places as unknown as typeof import("@/lib/placesCore.generated");
      const fx = mods.fixtures as unknown as typeof import("@/test-support/vaultAlbumFixtures");
      const idx = p.createPlaceIndex(p.decodeCitiesBin(fx.tinyCitiesBin()));
      expect(p.deviceTrips([{ id: "x", taken_at: 1_783_000_000, lat: 41.15, lng: -8.62 }], idx)[0]?.title_places).toEqual(["Porto"]);
      const st = mods.store as unknown as typeof import("./store.generated");
      const mem = (mods.mem as unknown as typeof import("@/test-support/memoryVaultOps")).createMemoryVaultOps();
      const store = st.createVaultAlbumStore(mem.ops, { now: () => 1, newId: () => "n" });
      await store.createAlbum({ title: "東京", layout: "story" });
      expect((await store.listAlbums())[0]?.title).toBe("東京");
    } finally {
      g.TextDecoder = saved.TextDecoder;
      g.TextEncoder = saved.TextEncoder;
      intl.RelativeTimeFormat = saved.RTF;
      intl.DisplayNames = saved.DN;
    }
  });
});
