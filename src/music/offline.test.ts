jest.mock("expo-file-system/legacy", () => require("@/offline/testing/memoryFs").fsModule);
jest.mock("expo-sqlite", () => require("@/offline/testing/sqliteNode").sqliteModule);
jest.mock("expo-network", () => ({
  NetworkStateType: { NONE: "NONE", CELLULAR: "CELLULAR", WIFI: "WIFI" },
  getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, type: "WIFI" })),
  addNetworkStateListener: jest.fn(() => ({ remove: () => {} })),
}));
jest.mock("@/api/client", () => ({ apiRequest: jest.fn(async () => { throw new Error("no network in tests"); }), EDGE_CHALLENGE_CODE: "edge_challenge" }));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "tok", refreshSession: jest.fn(async () => "refreshed") }));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
jest.mock("../../modules/dosya-media-extras", () => ({ setExcludedFromBackup: jest.fn(async () => true) }));
jest.mock("@/offline/sync", () => ({ runOfflineSync: jest.fn(async () => {}) }));
jest.mock("@/player/cache", () => ({ getCachedUri: jest.fn(async () => null) }));
jest.mock("@/files/api", () => ({ getDownloadUrl: jest.fn(async (id: string) => `https://r2/${id}`) }));

import { act, renderHook } from "@testing-library/react-native";
import { resetSqlite } from "@/offline/testing/sqliteNode";
import { putFile, resetFs } from "@/offline/testing/memoryFs";
import { beginSession, withCommit, __resetSessionForTests, type OfflineSession } from "@/offline/session";
import * as db from "@/offline/db";
import { closeOfflineDb, getFileRow, listMusicListPins, listPins, publishSaved } from "@/offline/db";
import { finalPath } from "@/offline/store";
import * as pins from "@/offline/pins";
import { runOfflineSync } from "@/offline/sync";
import { useOfflineStore } from "@/offline/offlineStore";
import { resolveTrackUrl } from "@/player/resolver";
import { musicItemToTrack } from "./tracks";
import type { MusicItem } from "./api";
import {
  isListDownloaded, musicItemToPinFile, removeListOffline, saveListOffline, useListOfflineStatus, useMusicListPinStore,
} from "./offline";

const song = (id: string, over: Partial<MusicItem> = {}): MusicItem => ({
  file_id: id, position: 0, added_by: "u", added_at: 1, name: `${id}.mp3`, size_bytes: 1000, extension: "mp3", meta: null, ...over,
});

let s: OfflineSession;

/** Mark a song's bytes as on the phone at `version`. */
async function markSaved(id: string, version = 1) {
  await withCommit(s, async () => {
    await publishSaved(s, id, { version, size: 1000, ext: "mp3", rendition: "none", renditionSize: null });
  });
  putFile(finalPath(s, id, version, "mp3"), 1000);
}

beforeEach(async () => {
  __resetSessionForTests();
  await closeOfflineDb();
  resetSqlite();
  resetFs();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  useOfflineStore.getState().reset();
  useMusicListPinStore.getState().reset();
  s = beginSession("acct");
});

describe("musicItemToPinFile", () => {
  it("holds what pinFile reads, unrestricted, version unknown", () => {
    const f = musicItemToPinFile(song("a", { name: "Song.flac", extension: "flac", size_bytes: 42 }));
    expect(f).toMatchObject({ id: "a", name: "Song.flac", extension: "flac", size_bytes: 42, lock_mode: "none", current_version: 0 });
    expect(pins.canPin(f, { inVault: false })).toEqual({ ok: true });
  });

  it("keeps a lock mode the row does carry", () => {
    const f = musicItemToPinFile({ ...song("a"), lock_mode: "view_only" } as MusicItem);
    expect(pins.canPin(f, { inVault: false }).ok).toBe(false);
  });
});

describe("saveListOffline", () => {
  it("saves every song and reports N of M", async () => {
    const items = [song("a"), song("b"), song("c")];
    const r = await saveListOffline("w1", { id: "L1" }, items);
    expect(r).toMatchObject({ saved: 3, failed: 0 });
    expect((await listPins(s)).map((p) => p.id).sort()).toEqual(["a", "b", "c"]);
    expect((await listMusicListPins(s)).filter((x) => x.list_id === "L1").map((x) => x.file_id).sort()).toEqual(["a", "b", "c"]);
    expect(runOfflineSync).toHaveBeenCalled();

    // Pinned is not saved: the row counts bytes actually on the phone.
    const { result } = renderHook(() => useListOfflineStatus(items));
    await act(async () => { await useOfflineStore.getState().refresh(); });
    expect(result.current).toEqual({ saved: 0, total: 3, bytes: 0 });
    await markSaved("a");
    await markSaved("b");
    await act(async () => { await useOfflineStore.getState().refresh(); });
    expect(result.current).toEqual({ saved: 2, total: 3, bytes: 2000 });
    await markSaved("c");
    await act(async () => { await useOfflineStore.getState().refresh(); });
    expect(result.current).toEqual({ saved: 3, total: 3, bytes: 3000 });
  });

  it("partial save reports count", async () => {
    const real = db.upsertPin;
    let n = 0;
    jest.spyOn(db, "upsertPin").mockImplementation(async (sess, row) => {
      n += 1;
      if (n === 3) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      return real(sess, row);
    });
    const items = [song("a"), song("b"), song("c")];
    const r = await saveListOffline("w1", { id: "L1" }, items);
    expect(r.saved).toBe(2);
    expect(r.failed).toBe(1);
    expect(r.failures).toEqual([{ fileId: "c", reason: "error" }]);
    // The failed song left nothing half written, and is not recorded as held
    // by the list, so Retry pins it.
    expect((await listPins(s)).map((p) => p.id).sort()).toEqual(["a", "b"]);
    expect((await listMusicListPins(s)).map((x) => x.file_id).sort()).toEqual(["a", "b"]);
  });

  it("saving N songs refreshes the offline store once and starts one sync", async () => {
    const refresh = jest.spyOn(useOfflineStore.getState(), "refresh");
    const items = Array.from({ length: 50 }, (_, i) => song(`s${i}`));
    const r = await saveListOffline("w1", { id: "L1" }, items);
    expect(r).toMatchObject({ saved: 50, failed: 0 });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(runOfflineSync).toHaveBeenCalledTimes(1);
    expect(await listPins(s)).toHaveLength(50);
  });

  it("a song pinning refuses counts as failed with a reason, no throw", async () => {
    const items = [song("a"), { ...song("b"), lock_mode: "full_lock" } as MusicItem];
    const r = await saveListOffline("w1", { id: "L1" }, items);
    expect(r).toEqual({ saved: 1, failed: 1, failures: [{ fileId: "b", reason: "restricted" }] });
    expect((await listPins(s)).map((p) => p.id)).toEqual(["a"]);
  });

  it("a song already saved keeps its pin and version; the list only records it", async () => {
    await pins.pinFile({ ...musicItemToPinFile(song("a")), current_version: 4 }, "w1");
    await markSaved("a", 4);
    const before = (await listPins(s)).find((p) => p.id === "a")!.revision;
    const r = await saveListOffline("w1", { id: "L1" }, [song("a")]);
    expect(r).toMatchObject({ saved: 1, failed: 0 });
    expect((await listPins(s)).find((p) => p.id === "a")!.revision).toBe(before);
    expect((await getFileRow(s, "a"))!.remote_version).toBe(4);
  });
});

describe("removeListOffline", () => {
  it("remove keeps songs pinned from Files or another list", async () => {
    // "files" was pinned from Files before any list saved it.
    await pins.pinFile(musicItemToPinFile(song("files")), "w1");
    await saveListOffline("w1", { id: "L1" }, [song("own"), song("shared"), song("files")]);
    await saveListOffline("w1", { id: "L2" }, [song("shared")]);

    await removeListOffline("L1", []);
    expect((await listPins(s)).map((p) => p.id).sort()).toEqual(["files", "shared"]);
    expect((await listMusicListPins(s)).map((x) => `${x.list_id}:${x.file_id}`)).toEqual(["L2:shared"]);

    // L1 created "shared"'s pin; L2 now holds it and removing L2 lets it go.
    await removeListOffline("L2", []);
    expect((await listPins(s)).map((p) => p.id)).toEqual(["files"]);
  });

  it("turning a long list off unpins every song in one batch (unpinFiles), no per-song unpin", async () => {
    const items = Array.from({ length: 30 }, (_, i) => song(`s${i}`));
    await saveListOffline("w1", { id: "L1" }, items);
    const batch = jest.spyOn(pins, "unpinFiles");
    const single = jest.spyOn(pins, "unpin");
    await removeListOffline("L1", items);
    expect(await listPins(s)).toEqual([]);
    expect(single).not.toHaveBeenCalled();
    expect(batch).toHaveBeenCalledTimes(1);
    expect([...batch.mock.calls[0][0]].sort()).toEqual(items.map((x) => x.file_id).sort());
  });

  it("removing the list that did not create a pin keeps it until the creating list goes too", async () => {
    await saveListOffline("w1", { id: "L1" }, [song("a")]);
    await saveListOffline("w1", { id: "L2" }, [song("a")]);
    await removeListOffline("L2", []);
    expect((await listPins(s)).map((p) => p.id)).toEqual(["a"]);
    await removeListOffline("L1", []);
    expect(await listPins(s)).toEqual([]);
  });
});

describe("unpinned outside the list", () => {
  it("a Files unpin lets the list go of the song, so a later Files pin survives turning the list off", async () => {
    await saveListOffline("w1", { id: "L1" }, [song("a"), song("b")]);
    await pins.unpin("a");
    expect((await listMusicListPins(s)).map((x) => x.file_id)).toEqual(["b"]);
    await pins.pinFile(musicItemToPinFile(song("a")), "w1");
    await removeListOffline("L1", []);
    expect((await listPins(s)).map((p) => p.id)).toEqual(["a"]);
  });
});

describe("downloaded mark", () => {
  it("a list is downloaded only when every song it holds is saved", async () => {
    await saveListOffline("w1", { id: "L1" }, [song("a"), song("b")]);
    await act(async () => { await useMusicListPinStore.getState().load(); await useOfflineStore.getState().refresh(); });
    const byList = useMusicListPinStore.getState().byList;
    expect(isListDownloaded(byList.L1, useOfflineStore.getState().savedFileIds)).toBe(false);
    await markSaved("a");
    await markSaved("b");
    await act(async () => { await useOfflineStore.getState().refresh(); });
    expect(isListDownloaded(byList.L1, useOfflineStore.getState().savedFileIds)).toBe(true);
    expect(isListDownloaded(undefined, useOfflineStore.getState().savedFileIds)).toBe(false);
    expect(isListDownloaded([], useOfflineStore.getState().savedFileIds)).toBe(false);
  });
});

describe("stale pinned version is not used", () => {
  it("a saved copy at v2 with the item at v3 streams instead, and the pin is refreshed by the sync", async () => {
    await saveListOffline("w1", { id: "L1" }, [song("a")]);
    // The pin is a file pin: sync.ts re-reads /api/files/:id for it on every
    // run and re-downloads when current_version moved on.
    expect((await listPins(s)).find((p) => p.id === "a")).toMatchObject({ kind: "file" });
    expect(runOfflineSync).toHaveBeenCalledWith({ reason: "pin" });
    await markSaved("a", 2);
    const track = { ...musicItemToTrack(song("a"), "L1"), version: 3 };
    expect(await resolveTrackUrl(track)).toEqual({ url: "https://r2/a", fromCache: false });
    // Same version: the saved copy plays.
    expect((await resolveTrackUrl({ ...track, version: 2 })).fromCache).toBe(true);
  });
});
