/**
 * What happens to an upload, a download or a listing when the person moves on
 * before it is done. The store and its real engine run here; only the
 * encryption library's calls are faked, so a test can hold any of them open.
 */
type Waiting = { name: string; done: () => void; fail: (message: string) => void };
type Deps = { ws: { workspaceId: string }; api: { commit: (body: unknown) => Promise<unknown> } };
const mockLib = {
  uploads: [] as string[],
  committed: [] as string[],
  waiting: [] as Waiting[],
  downloads: [] as string[],
  holdLists: false,
  lists: [] as { key: string; answer: () => void; fail: () => void }[],
  holdOpens: new Set<string>(),
  opens: [] as { space: string; answer: () => void; fail: () => void }[],
  openedAs: [] as [string, boolean][],
  holdMakes: false,
  makes: [] as { answer: () => void; fail: () => void }[],
  holdScope: false,
  scopeCalls: [] as { answer: () => void; fail: () => void }[],
  scopes: [] as string[],
  holdWrites: false,
  writes: [] as (() => void)[],
};

jest.mock("@dosya-dev/e2ee-client", () => {
  const written = async () => { if (mockLib.holdWrites) await new Promise<void>((r) => mockLib.writes.push(r)); };
  return {
    WorkspaceRekeyedError: class extends Error {},
    createHighWaterPersistence: () => ({ load: async () => undefined, onAdvance: () => () => {} }),
    unlock: async () => ({ kek: new Uint8Array(1), identity: {} }),
    createWorkspace: async (_a: unknown, _s: unknown, id: string) => {
      if (mockLib.holdMakes) {
        await new Promise<void>((answer, reject) => mockLib.makes.push({ answer, fail: () => reject(new Error("e2ee: commit request failed (500)")) }));
      }
      return { workspaceId: id, wk: new Uint8Array(1), wkVersion: 1 };
    },
    openWorkspace: async (_a: unknown, _s: unknown, id: string, opts: { selfFounded: boolean }) => {
      mockLib.openedAs.push([id, opts.selfFounded]);
      if (mockLib.holdOpens.has(id)) {
        await new Promise<void>((answer, reject) => mockLib.opens.push({ space: id, answer, fail: () => reject(new Error("e2ee: get-head request failed (500)")) }));
      }
      return { workspaceId: id, wk: new Uint8Array(1), wkVersion: 1 };
    },
    readWorkspaceName: async () => null,
    renameWorkspace: async () => {},
    openHeadSnapshot: async (_a: unknown, _s: unknown, ws: { workspaceId: string }) => ({
      folder: async (folderId: string) => {
        // The other half of the top of a Space: nothing in it here.
        if (folderId === "") return new Map();
        const key = `${ws.workspaceId}:${folderId}`;
        if (mockLib.holdLists) {
          await new Promise<void>((answer, reject) => mockLib.lists.push({ key, answer, fail: () => reject(new Error("e2ee: get-head request failed (500)")) }));
        }
        return new Map([["f", { id: "f", name: key, kind: "file", meta: {}, timestamp: 1 }]]);
      },
    }),
    commitFolderOps: written,
    deleteEntry: written,
    uploadFileStreaming: async (deps: Deps, folderId: string, name: string) => {
      const where = `${name} -> ${deps.ws.workspaceId}:${folderId}`;
      mockLib.uploads.push(where);
      await new Promise<void>((done, reject) => mockLib.waiting.push({ name, done, fail: (m) => reject(new Error(m)) }));
      await deps.api.commit({});
      mockLib.committed.push(where);
      return { fileId: `id-${name}` };
    },
    downloadFileTo: async (deps: Deps, folderId: string, entryId: string) => {
      mockLib.downloads.push(`${entryId} <- ${deps.ws.workspaceId}:${folderId}`);
      return { totalSize: 0 };
    },
  };
});
const mockKept = new Map<string, string>();
jest.mock("@/lib/keychain", () => ({
  getItem: async (k: string) => mockKept.get(k) ?? null,
  setItem: async (k: string, v: string) => { mockKept.set(k, v); },
  deleteItem: async (k: string) => { mockKept.delete(k); },
}));
/** Set by a test that wants a file to take a while to be read, or something to take a while to be looked up in the cache. */
const mockSlow: { source: Promise<void> | null; cache: Promise<void> | null } = { source: null, cache: null };
jest.mock("./fileSource", () => ({
  fileSourceFromUri: async () => { await mockSlow.source; return { totalSize: 3, boundaries: [{ offset: 0, size: 3 }], read: async () => new Uint8Array(3), close: () => {} }; },
}));
jest.mock("./cache", () => ({
  cachePathFor: (ws: string, id: string, _v: number, name: string) => ({ dir: `/c/${ws}/${id}`, fileName: name }),
  cachedFile: async () => { await mockSlow.cache; return null; },
  createCacheSink: (t: { dir: string; fileName: string }) => ({ sink: async () => {}, finish: async () => `${t.dir}/${t.fileName}`, abort: async () => {} }),
  wipeVaultCache: async () => {},
}));

import { useWorkspaceStore } from "@/files/workspaceStore";
import { setVaultAlbumUploadHandler } from "./album/uploadHook";
import { createVaultEngine } from "./engine";
import { downloadForAlbum, lockVaultForPurge, uploadTarget, useVault, type KnownSpace } from "./store";

const vault = () => useVault.getState();
const flush = async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
/** Lets every file on its way finish, and every one that starts because of it. */
const finishUploads = async () => {
  while (mockLib.waiting.length > 0) {
    mockLib.waiting.shift()!.done();
    await flush();
  }
};
const shown = () => vault().entries.map((e) => e.name);
const rows = () => Object.values(vault().transfers).map((t) => [t.name, t.error, t.retry]);
const send = (folderId: string, name: string) => vault().uploadFromUri(folderId, name, `file:///tmp/${name}`);

const SPACES: KnownSpace[] = [
  { id: "A", name: "Private", selfFounded: true, globalWorkspaceId: "gw-1", shared: false },
  { id: "T", name: "Team", selfFounded: false, globalWorkspaceId: "gw-9", shared: true },
  { id: "L", name: "Old", selfFounded: true, globalWorkspaceId: null, shared: false },
];

beforeEach(async () => {
  for (const list of [mockLib.uploads, mockLib.committed, mockLib.waiting, mockLib.downloads, mockLib.lists, mockLib.opens, mockLib.openedAs, mockLib.makes, mockLib.scopeCalls, mockLib.scopes, mockLib.writes]) list.length = 0;
  mockLib.holdLists = false;
  mockLib.holdMakes = false;
  mockLib.holdScope = false;
  mockLib.holdWrites = false;
  mockLib.holdOpens.clear();
  mockSlow.source = null;
  mockSlow.cache = null;
  mockKept.clear();
  // Signs out, so that no file left over from the test before is offered again.
  await lockVaultForPurge("acct-1");
  mockKept.set("dosya.vault.workspaces.acct-1", JSON.stringify(SPACES));
  useWorkspaceStore.setState({ activeId: "gw-1", hydrated: true });
  vault().__setEngine(createVaultEngine({
    runtime: async () => {},
    client: () => ({
      api: {
        commit: async () => ({ version: 1 }),
        putWorkspaceScope: async (space: string, gw: string) => {
          if (mockLib.holdScope) await new Promise<void>((answer, reject) => mockLib.scopeCalls.push({ answer, fail: () => reject(new Error("e2ee: workspace-scope request failed (500)")) }));
          mockLib.scopes.push(`${space} in ${gw}`);
        },
      } as never,
      transport: {} as never,
    }),
  }));
  await vault().lock();
  await vault().hydrate("acct-1");
  await vault().unlock("p");
});

describe("an upload stays in the Space it started in", () => {
  it("the repair of a Space with no storage workspace goes to that Space, in the workspace it started in", async () => {
    await vault().openSpace("L");
    const upload = send("root", "1.pdf");
    await flush();
    await vault().openSpace("T");
    useWorkspaceStore.setState({ activeId: "gw-2" });
    mockLib.waiting.shift()!.fail("e2ee: chunk-upload-url request failed (412)");
    await flush();
    await finishUploads();
    expect(await upload).toBe(true);
    expect(mockLib.scopes).toEqual(["L in gw-1"]);
    expect(mockLib.committed).toEqual(["1.pdf -> L:root"]);
    expect(vault().spaces.map((s) => [s.id, s.globalWorkspaceId])).toEqual([["A", "gw-1"], ["T", "gw-9"], ["L", "gw-1"]]);
  });

  it("and in none when no Space was open, also when one opens while the phone still reads the file", async () => {
    let read!: () => void;
    mockSlow.source = new Promise((r) => { read = r; });
    const upload = send("root", "1.pdf");
    await vault().openSpace("T");
    read();
    await flush();
    expect(mockLib.uploads).toEqual([]);
    expect(await upload).toBe(false);
    expect(rows()).toEqual([["1.pdf", "Couldn't upload 1.pdf.", { spaceId: null, folderId: "root", fileUri: "file:///tmp/1.pdf" }]]);
  });

  it.each([["A", true], ["T", false]])("also when it was not opened since the unlock: %s is opened as what this phone knows it to be", async (id, madeHere) => {
    const upload = vault().uploadFromUri("fold", "1.pdf", "file:///tmp/1.pdf", undefined, uploadTarget(id));
    await flush();
    await finishUploads();
    expect(await upload).toBe(true);
    expect(mockLib.openedAs).toEqual([[id, madeHere]]);
    expect(mockLib.committed).toEqual([`1.pdf -> ${id}:fold`]);
    expect(vault().activeSpaceId).toBeNull();
  });

  it("the album gets the file as one of that Space, never as one of the Space that is open by now", async () => {
    const got: string[] = [];
    await vault().openSpace("A");
    const upload = send("root", "1.jpg");
    await flush();
    await vault().openSpace("T");
    const off = setVaultAlbumUploadHandler("T", (u) => { got.push(`${u.name} in ${u.spaceId}`); });
    await finishUploads();
    expect(await upload).toBe(true);
    off();
    expect(got).toEqual([]);

    await vault().openSpace("A");
    const second = send("root", "2.jpg");
    await flush();
    const offA = setVaultAlbumUploadHandler("A", (u) => { got.push(`${u.name} in ${u.spaceId}`); });
    await finishUploads();
    expect(await second).toBe(true);
    offA();
    expect(got).toEqual(["2.jpg in A"]);
  });
});

describe("the listing on screen is the one of the folder the person is in", () => {
  it("not the one of the folder an upload just finished in", async () => {
    await vault().openSpace("A");
    await vault().refreshFolder("fold");
    const upload = send("fold", "1.jpg");
    await flush();
    vault().clearEntries();
    await vault().refreshFolder("root");
    await finishUploads();
    expect(await upload).toBe(true);
    expect(shown()).toEqual(["A:root"]);
    expect(rows()).toEqual([]);
  });

  it("nor when the upload finished in another Space", async () => {
    await vault().openSpace("A");
    await vault().refreshFolder("fold");
    const upload = send("fold", "1.jpg");
    await flush();
    await vault().openSpace("T");
    await vault().refreshFolder("root");
    await finishUploads();
    expect(await upload).toBe(true);
    expect(shown()).toEqual(["T:root"]);
  });

  it("nor does an upload that fails somewhere else hide that it could not be read", async () => {
    await vault().openSpace("A");
    await vault().refreshFolder("fold");
    const upload = send("fold", "1.jpg");
    await flush();
    await vault().openSpace("T");
    mockLib.holdLists = true;
    const listing = vault().refreshFolder("root");
    await flush();
    mockLib.lists[0]!.fail();
    await listing;
    mockLib.waiting.shift()!.fail("Network request failed");
    expect(await upload).toBe(false);
    expect(vault().error).toBe("Couldn't load this folder.");
    // Nor does the next file of the same upload, when it begins and when it fails.
    const next = vault().uploadFromUri("fold", "2.jpg", "file:///tmp/2.jpg", undefined, uploadTarget("A"));
    await flush();
    expect(vault().error).toBe("Couldn't load this folder.");
    mockLib.waiting.shift()!.fail("Network request failed");
    expect(await next).toBe(false);
    expect(vault().error).toBe("Couldn't load this folder.");
    expect(rows().map((r) => r[1])).toEqual(["Couldn't upload 1.jpg.", "Couldn't upload 2.jpg."]);
  });

  it("which is read again when a file has just arrived in it", async () => {
    await vault().openSpace("A");
    await vault().refreshFolder("fold");
    const upload = send("fold", "1.jpg");
    await flush();
    mockLib.holdLists = true;
    mockLib.waiting.shift()!.done();
    await flush();
    expect(mockLib.lists.map((l) => l.key)).toEqual(["A:fold"]);
    mockLib.lists.shift()!.answer();
    expect(await upload).toBe(true);
    expect(shown()).toEqual(["A:fold"]);
  });

  it("also when that is the top of a Space that has only just opened", async () => {
    await vault().openSpace("A");
    const upload = send("root", "1.jpg");
    await flush();
    await finishUploads();
    expect(await upload).toBe(true);
    expect(shown()).toEqual(["A:root"]);
  });

  it("not the one of the folder before it that answers late", async () => {
    await vault().openSpace("A");
    mockLib.holdLists = true;
    const before = vault().refreshFolder("fold");
    await flush();
    vault().clearEntries();
    const now = vault().refreshFolder("root");
    await flush();
    mockLib.lists[1]!.answer();
    await now;
    expect(shown()).toEqual(["A:root"]);
    mockLib.lists[0]!.answer();
    await before;
    expect(shown()).toEqual(["A:root"]);
  });

  it("and stays empty until its own one is there, whatever still answers", async () => {
    await vault().openSpace("A");
    mockLib.holdLists = true;
    mockLib.holdOpens.add("T");
    // The folder was left for a screen that has not asked for its own listing yet.
    const left = vault().refreshFolder("fold");
    await flush();
    vault().clearEntries();
    mockLib.lists.shift()!.answer();
    await left;
    expect(shown()).toEqual([]);
    // It was left for another Space, and that one is still opening.
    const before = vault().refreshFolder("fold");
    await flush();
    const opening = vault().openSpace("T");
    mockLib.lists.shift()!.answer();
    await before;
    expect(shown()).toEqual([]);
    mockLib.opens[0]!.answer();
    expect(await opening).toBe(true);
    expect(shown()).toEqual([]);
  });

  it("nor does one come up that answers after a new Space could not be made", async () => {
    await vault().openSpace("A");
    mockLib.holdLists = true;
    const left = vault().refreshFolder("fold");
    await flush();
    mockLib.holdMakes = true;
    const making = vault().createSpace("Brand new");
    await flush();
    mockLib.makes[0]!.fail();
    expect(await making).toBeNull();
    mockLib.lists[0]!.answer();
    await left;
    expect(vault()).toMatchObject({ activeSpaceId: null, entries: [], busy: false });
  });

  it("and a folder before it that fails late does not make it say so", async () => {
    await vault().openSpace("A");
    mockLib.holdLists = true;
    const before = vault().refreshFolder("fold");
    await flush();
    const now = vault().refreshFolder("root");
    await flush();
    mockLib.lists[1]!.answer();
    await now;
    mockLib.lists[0]!.fail();
    await before;
    expect(vault().error).toBeNull();
    expect(shown()).toEqual(["A:root"]);
    expect(vault().busy).toBe(false);
  });

  it("nor does a folder made, or a file deleted, in the folder before it bring that one back", async () => {
    await vault().openSpace("A");
    await vault().refreshFolder("fold");
    mockLib.holdWrites = true;
    const made = vault().createFolder("fold", "New");
    const deleted = vault().deleteEntry("fold", vault().entries[0]!);
    await flush();
    vault().clearEntries();
    await vault().refreshFolder("root");
    for (const go of mockLib.writes) go();
    expect(await made).toBe(true);
    expect(await deleted).toBe(true);
    expect(shown()).toEqual(["A:root"]);
    expect(vault().busy).toBe(false);
  });

  it("while a folder made in the folder on screen shows up there", async () => {
    await vault().openSpace("A");
    await vault().refreshFolder("fold");
    mockLib.holdLists = true;
    const made = vault().createFolder("fold", "New");
    await flush();
    expect(mockLib.lists.map((l) => l.key)).toEqual(["A:fold"]);
    mockLib.lists[0]!.answer();
    expect(await made).toBe(true);
    expect(vault().busy).toBe(false);
  });
});

// As from the Photos screen, which lists no folder.
describe("a change in a folder that is not on screen", () => {
  it.each([
    ["a folder made", () => vault().createFolder("fold", "New")],
    ["a file deleted", () => vault().deleteEntry("fold", { id: "f", name: "a.jpg", kind: "file", size: 1, timestamp: 1 })],
  ])("lists nothing and leaves nobody waiting (%s)", async (_what, change) => {
    await vault().openSpace("A");
    expect(await change()).toBe(true);
    expect(vault()).toMatchObject({ entries: [], busy: false, error: null });
  });
});

describe("the Space on screen is the one the person opened last", () => {
  it("when the one before it opens late", async () => {
    mockLib.holdOpens.add("A");
    const first = vault().openSpace("A");
    await flush();
    expect(await vault().openSpace("T")).toBe(true);
    await vault().refreshFolder("root");
    mockLib.opens[0]!.answer();
    // Not opened, so that nobody goes to its screen.
    expect(await first).toBe(false);
    expect(vault().activeSpaceId).toBe("T");
    expect(shown()).toEqual(["T:root"]);
    await vault().refreshFolder("root");
    expect(shown()).toEqual(["T:root"]);
  });

  it("when the one before it fails late", async () => {
    mockLib.holdOpens.add("A");
    const first = vault().openSpace("A");
    await flush();
    expect(await vault().openSpace("T")).toBe(true);
    await vault().refreshFolder("root");
    mockLib.opens[0]!.fail();
    expect(await first).toBe(false);
    expect(vault().activeSpaceId).toBe("T");
    expect(shown()).toEqual(["T:root"]);
    expect(vault().error).toBeNull();
  });

  it("when a new Space asked for before it is made late: that one is kept, not opened", async () => {
    mockLib.holdMakes = true;
    const making = vault().createSpace("Brand new");
    await flush();
    expect(await vault().openSpace("T")).toBe(true);
    mockLib.makes[0]!.answer();
    expect(await making).toBeNull();
    expect(vault().activeSpaceId).toBe("T");
    await vault().refreshFolder("root");
    expect(shown()).toEqual(["T:root"]);
    expect(vault().spaces.map((s) => s.name)).toContain("Brand new");
  });

  it("when a new Space asked for before it cannot be made", async () => {
    mockLib.holdMakes = true;
    const making = vault().createSpace("Brand new");
    await flush();
    expect(await vault().openSpace("T")).toBe(true);
    await vault().refreshFolder("root");
    mockLib.makes[0]!.fail();
    expect(await making).toBeNull();
    expect(vault()).toMatchObject({ activeSpaceId: "T", busy: false, error: "Couldn't create the Space." });
    expect(shown()).toEqual(["T:root"]);
  });

  it("when a new Space is still being attached to the storage workspace: it is kept, not opened", async () => {
    mockLib.holdScope = true;
    const making = vault().createSpace("Brand new");
    await flush();
    expect(await vault().openSpace("T")).toBe(true);
    await vault().refreshFolder("root");
    mockLib.scopeCalls[0]!.answer();
    expect(await making).toBeNull();
    expect(vault().activeSpaceId).toBe("T");
    expect(shown()).toEqual(["T:root"]);
    expect(vault().spaces.map((s) => [s.name, s.globalWorkspaceId])).toContainEqual(["Brand new", "gw-1"]);
    expect(mockKept.get("dosya.vault.workspaces.acct-1")).toContain("Brand new");
  });
});

describe("a file read from the Vault comes from the Space it was asked for in", () => {
  it("also when another Space opens before the first byte is read", async () => {
    await vault().openSpace("A");
    let go!: () => void;
    mockSlow.cache = new Promise((r) => { go = r; });
    const file = { id: "f", name: "a.jpg", kind: "file" as const, size: 1, timestamp: 1 };
    const opened = vault().downloadToCache("fold", file);
    const forAlbum = downloadForAlbum("A", "fold", "g", "b.jpg");
    await vault().openSpace("T");
    go();
    expect(await opened).toBe("/c/A/f/a.jpg");
    expect(await forAlbum).toBe("/c/A/album-src-g/b.jpg");
    expect(mockLib.downloads.sort()).toEqual(["f <- A:fold", "g <- A:fold"]);
  });
});

describe("locking the Vault while a file is on its way", () => {
  const cutShort = (name: string) => [name, `Couldn't upload ${name}.`, { spaceId: "A", folderId: "fold", fileUri: `file:///tmp/${name}` }];

  it("stops it, names it nowhere while locked, and offers it again after the unlock", async () => {
    await vault().openSpace("A");
    const upload = send("fold", "tax-return.pdf");
    await flush();
    await vault().lock();
    await finishUploads();
    expect(await upload).toBe(false);
    expect(mockLib.committed).toEqual([]);
    expect(JSON.stringify(vault())).not.toContain("tax-return");
    await vault().unlock("p");
    expect(rows()).toEqual([cutShort("tax-return.pdf")]);
    // And as long as it did not get there: also after the next lock and unlock.
    await vault().lock();
    expect(JSON.stringify(vault())).not.toContain("tax-return");
    await vault().unlock("p");
    expect(rows()).toEqual([cutShort("tax-return.pdf")]);
    // Until the person tries again, or lets it go.
    const [id] = Object.keys(vault().transfers);
    const again = vault().uploadFromUri("fold", "tax-return.pdf", "file:///tmp/tax-return.pdf", id, uploadTarget("A"));
    await flush();
    await finishUploads();
    expect(await again).toBe(true);
    await vault().lock();
    await vault().unlock("p");
    expect(rows()).toEqual([]);
  });

  it("offers every file of the pick that did not make it: the one that failed before, the one on its way and the one after it", async () => {
    await vault().openSpace("A");
    const target = uploadTarget("A");
    const picked = async () => {
      for (const name of ["1.pdf", "2.pdf", "3.pdf", "4.pdf"]) await vault().uploadFromUri("fold", name, `file:///tmp/${name}`, undefined, target);
    };
    const all = picked();
    await flush();
    mockLib.waiting.shift()!.done();
    await flush();
    mockLib.waiting.shift()!.fail("e2ee: chunk upload failed (500)");
    await flush();
    await vault().lock();
    expect(vault().transfers).toEqual({});
    await finishUploads();
    await all;
    await vault().unlock("p");
    expect(rows().map((r) => r[0]).sort()).toEqual(["2.pdf", "3.pdf", "4.pdf"]);
    expect(rows().every((r) => r[1] && r[2])).toBe(true);
    // One that is let go does not come back.
    vault().dismissTransfer(Object.values(vault().transfers).find((row) => row.name === "2.pdf")!.id);
    await vault().lock();
    await vault().unlock("p");
    expect(rows().map((r) => r[0]).sort()).toEqual(["3.pdf", "4.pdf"]);
  });

  it("offers a file that failed before the lock only once when it was being tried again", async () => {
    await vault().openSpace("A");
    const first = send("fold", "1.pdf");
    await flush();
    mockLib.waiting.shift()!.fail("e2ee: chunk upload failed (500)");
    await first;
    const [id] = Object.keys(vault().transfers);
    const again = vault().uploadFromUri("fold", "1.pdf", "file:///tmp/1.pdf", id, uploadTarget("A"));
    await flush();
    await vault().lock();
    await vault().unlock("p");
    await finishUploads();
    expect(await again).toBe(false);
    expect(rows()).toEqual([cutShort("1.pdf")]);
  });

  it("brings back no failed download: its row has nothing to try again with", async () => {
    useVault.setState({ transfers: { "dl-1": { id: "dl-1", name: "old.pdf", kind: "download", done: 0, total: 1, error: "Couldn't download old.pdf." } } });
    await vault().lock();
    await vault().unlock("p");
    expect(rows()).toEqual([]);
  });

  it("offers it at once when the Vault is unlocked again by the time it stops", async () => {
    await vault().openSpace("A");
    const upload = send("fold", "1.pdf");
    await flush();
    await vault().lock();
    await vault().unlock("p");
    await vault().openSpace("T");
    expect(rows()).toEqual([]);
    await finishUploads();
    expect(await upload).toBe(false);
    expect(mockLib.committed).toEqual([]);
    expect(rows()).toEqual([cutShort("1.pdf")]);
    // Somebody else's screen: what it lists, and the Space that is open, stay.
    expect(vault().activeSpaceId).toBe("T");
  });

  it("does not even begin with it when that happened while the phone was still reading it", async () => {
    await vault().openSpace("A");
    let read!: () => void;
    mockSlow.source = new Promise((r) => { read = r; });
    const upload = send("fold", "1.pdf");
    await vault().lock();
    await vault().unlock("p");
    await vault().openSpace("A");
    read();
    await flush();
    expect(mockLib.uploads).toEqual([]);
    expect(await upload).toBe(false);
    expect(rows()).toEqual([cutShort("1.pdf")]);
  });

  it("nor after the repair of a Space with no storage workspace", async () => {
    await vault().openSpace("L");
    mockLib.holdScope = true;
    const upload = send("fold", "1.pdf");
    await flush();
    mockLib.waiting.shift()!.fail("e2ee: chunk-upload-url request failed (412)");
    await flush();
    await vault().lock();
    await vault().unlock("p");
    await vault().openSpace("L");
    mockLib.scopeCalls[0]!.answer();
    await flush();
    expect(mockLib.uploads).toEqual(["1.pdf -> L:fold"]);
    expect(await upload).toBe(false);
    expect(rows().map((r) => r[0])).toEqual(["1.pdf"]);
  });

  it("never offers it to the next account that signs in", async () => {
    await vault().openSpace("A");
    const early = send("fold", "1.pdf");
    await flush();
    await vault().lock();
    await finishUploads();
    expect(await early).toBe(false);
    await vault().unlock("p");
    await vault().openSpace("A");
    const late = send("fold", "2.pdf");
    await flush();
    await lockVaultForPurge("acct-1");
    await vault().hydrate("acct-2");
    await vault().unlock("p");
    await finishUploads();
    expect(await late).toBe(false);
    expect(rows()).toEqual([]);
    expect(mockLib.committed).toEqual([]);
  });

  it("nor when it stopped before the sign-out", async () => {
    await vault().openSpace("A");
    const upload = send("fold", "1.pdf");
    await flush();
    await vault().lock();
    await finishUploads();
    expect(await upload).toBe(false);
    await lockVaultForPurge("acct-1");
    await vault().hydrate("acct-2");
    await vault().unlock("p");
    expect(rows()).toEqual([]);
  });

  it("nor when it failed before the sign-out, with no lock in between", async () => {
    await vault().openSpace("A");
    const upload = send("fold", "1.pdf");
    await flush();
    mockLib.waiting.shift()!.fail("e2ee: chunk upload failed (500)");
    expect(await upload).toBe(false);
    expect(rows()).toHaveLength(1);
    await lockVaultForPurge("acct-1");
    await vault().hydrate("acct-2");
    await vault().unlock("p");
    expect(rows()).toEqual([]);
  });
});
