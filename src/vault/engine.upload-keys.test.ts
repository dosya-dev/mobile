import { createMinimalSubtle, decryptFileManifest, decryptFolderIndex, fromB64, generateIdentityBundle, randomBytes, setCryptoBackend, toHex } from "@dosya-dev/e2ee-core";
import * as client from "@dosya-dev/e2ee-client";
import type { ApiClient, CommitBody, HeadResponse, RotateBody, Session, Workspace } from "@dosya-dev/e2ee-client";
import { createMobileBackend } from "./backend";
import { installSubtleGlobal } from "./cryptoGlobal";
import { createVaultEngine, type VaultEngine } from "./engine";

/**
 * Which Space a file ends up in, and which key it is sealed with, when another
 * Space is opened, the Vault is locked or a member is removed while the file is
 * on its way. Real encryption with the phone's own backend, against an
 * in-memory server; only `unlock` is faked, because it needs the passphrase
 * service.
 */
const mockWired: { session: Session | null } = { session: null };
jest.mock("@dosya-dev/e2ee-client", () => ({
  __esModule: true,
  ...jest.requireActual("@dosya-dev/e2ee-client"),
  // Every unlock hands out a session of its own, as the real one does.
  unlock: async () => ({ ...mockWired.session }),
}));

jest.setTimeout(120_000);

type Member = { userId: string; email: string; ed25519Pub: string; x25519Pub: string };
type Grant = { wkVersion: number; sealed: string; granterEd25519Pub: string | null };

/** One Space as the server holds it. */
function emptySpace() {
  return {
    heads: [] as { version: number; signedRoot: string; rootHash: string }[],
    folders: new Map<string, HeadResponse["folderIndexes"][number]>(),
    log: [] as { seq: number; entryBlob: string }[],
    members: new Map<string, Member>(),
    grants: new Map<string, Grant>(),
  };
}

function fakeServer() {
  const spaces = new Map<string, ReturnType<typeof emptySpace>>();
  const directory = new Map<string, Member>();
  const chunks = new Map<string, Uint8Array>();
  const holds: { method: string; answered: boolean; reached: () => void; go: Promise<void> }[] = [];
  /** The steps of a write that reached the server, in order. */
  const calls: string[] = [];

  /** The next call of `method` waits: before it does anything, or (`answered`) with its work done and only the answer missing. */
  function hold(method: string, answered = false) {
    let reached!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((r) => { reached = r; });
    const go = new Promise<void>((r) => { release = r; });
    holds.push({ method, answered, reached, go });
    return { arrived, release };
  }
  async function gate<T>(method: string, work: () => T): Promise<T> {
    calls.push(method);
    const at = holds.findIndex((h) => h.method === method);
    if (at < 0) return work();
    const [h] = holds.splice(at, 1);
    const early = h.answered ? { out: work() } : null;
    h.reached();
    await h.go;
    return early ? early.out : work();
  }

  const at = (id: string) => {
    if (!spaces.has(id)) spaces.set(id, emptySpace());
    return spaces.get(id)!;
  };
  const top = (id: string) => at(id).heads[at(id).heads.length - 1];
  const place = (body: { workspaceId: string; signedRoot: string; rootHash: string }) => {
    const version = (top(body.workspaceId)?.version ?? 0) + 1;
    at(body.workspaceId).heads.push({ version, signedRoot: body.signedRoot, rootHash: body.rootHash });
    return { version };
  };
  const byId = (userId: string) => [...directory.values()].find((m) => m.userId === userId)!;

  function apiFor(userId: string): ApiClient {
    return {
      getHead: (id: string) => gate("getHead", () => (top(id) ? { ...top(id), folderIndexes: [...at(id).folders.values()] } : null)),
      getMembershipLog: async (id: string) => [...at(id).log],
      commit: (body: CommitBody) => gate("commit", () => {
        const current = top(body.workspaceId)?.version ?? null;
        if (body.expectedPrev !== current) return { conflict: { currentVersion: current as number } };
        for (const f of body.changedFolderIndexes ?? []) at(body.workspaceId).folders.set(f.folderId, f);
        for (const e of body.membershipEntries ?? []) at(body.workspaceId).log.push(e);
        return place(body);
      }),
      async putWorkspaceGrant(id: string, wkVersion: number, sealed: string, granter?: string) {
        at(id).grants.set(userId, { wkVersion, sealed, granterEd25519Pub: granter ?? null });
        at(id).members.set(userId, byId(userId));
      },
      getWorkspaceGrant: async (id: string) => at(id).grants.get(userId) ?? null,
      lookupUserPubkey: async (email: string) => directory.get(email) ?? null,
      async grantMember(id: string, grantee: string, wkVersion: number, sealed: string, granter: string, entry: { seq: number; entryBlob: string }) {
        at(id).grants.set(grantee, { wkVersion, sealed, granterEd25519Pub: granter });
        at(id).members.set(grantee, byId(grantee));
        at(id).log.push(entry);
      },
      listMembers: async (id: string) => [...at(id).members.values()].map((m) => ({ ...m, grant: at(id).grants.get(m.userId) ?? null })),
      rotate: (body: RotateBody) => gate("rotate", () => {
        const space = at(body.workspaceId);
        if (body.expectedPrev !== top(body.workspaceId).version) return { conflict: { currentVersion: top(body.workspaceId).version } };
        for (const f of body.changedFolderIndexes) space.folders.set(f.folderId, f);
        for (const g of body.grants) space.grants.set(g.memberUserId, { wkVersion: g.wkVersion, sealed: g.sealed, granterEd25519Pub: g.granterEd25519Pub });
        space.grants.delete(body.removedUserId);
        space.members.delete(body.removedUserId);
        space.log.push(body.membershipEntry);
        return place(body);
      }),
      chunkUploadUrl: (id: string, chunk: string) => gate("chunkUploadUrl", () => `https://r2.test/${id}/${chunk}`),
      chunkDownloadUrl: async (id: string, chunk: string) => `https://r2.test/${id}/${chunk}`,
    } as unknown as ApiClient;
  }

  return {
    hold,
    calls,
    apiFor,
    register: (m: Member) => directory.set(m.email, m),
    transport: {
      putChunk: (url: string, bytes: Uint8Array) => gate("putChunk", () => { chunks.set(url, bytes); }),
      getChunk: async (url: string) => chunks.get(url)!,
    },
    version: (id: string) => top(id).version,
    folder: (id: string, folderId: string) => at(id).folders.get(folderId),
    folderIds: (id: string) => [...at(id).folders.keys()],
  };
}

const newSession = async (): Promise<Session> => ({ kek: await randomBytes(32), identity: await generateIdentityBundle() });
const memberOf = (userId: string, s: Session): Member => ({
  userId,
  email: `${userId}@example.com`,
  ed25519Pub: toHex(s.identity.ed25519.publicKey),
  x25519Pub: toHex(s.identity.x25519.publicKey),
});

const A = { id: "ws-a", selfFounded: true };
const B = { id: "ws-b", selfFounded: true };

let server: ReturnType<typeof fakeServer>;
let engine: VaultEngine;
let owner: Session;

beforeAll(async () => {
  installSubtleGlobal(createMinimalSubtle());
  setCryptoBackend(await createMobileBackend());
});

beforeEach(async () => {
  server = fakeServer();
  owner = await newSession();
  mockWired.session = owner;
  server.register(memberOf("owner", owner));
  const marks = new Map<string, string>();
  engine = createVaultEngine({
    client: () => ({ api: server.apiFor("owner"), transport: server.transport }),
    runtime: async () => {},
    highWaterStore: { get: async (k) => marks.get(k) ?? null, set: async (k, v) => { marks.set(k, v); } },
  });
  await engine.unlock("p");
});

/** A file whose content is its own name. */
function sourceOf(name: string) {
  const bytes = new TextEncoder().encode(name);
  return { totalSize: bytes.length, boundaries: [{ offset: 0, size: bytes.length }], read: async (offset: number, size: number) => bytes.slice(offset, offset + size) };
}
const upload = (name: string, into?: { id: string; selfFounded: boolean }, folderId = "root") => engine.uploadFile(folderId, name, sourceOf(name), into);
/** What became of an upload: `done`, or why it was refused. */
const outcome = (p: Promise<unknown>) => p.then(() => "done", (e: Error) => e.message);
const names = async (folderId = "root") => (await engine.listFolder(folderId)).map((e) => e.name);

/** The names and texts that somebody who opens the Space from scratch finds in a folder. */
async function read(space: { id: string }, folderId = "root") {
  const api = server.apiFor("owner");
  const ws = await client.openWorkspace(api, owner, space.id, { selfFounded: true });
  const deps = { api, transport: server.transport, session: owner, ws };
  const out: string[] = [];
  for (const e of (await client.listFolder(api, owner, ws, folderId)).values()) {
    if (e.kind === "file") out.push(`${e.name}: ${new TextDecoder().decode(await client.downloadFile(deps, folderId, e.id))}`);
  }
  return out.sort();
}

describe("a file and the Space it was started for", () => {
  it("goes there also when another Space is open, which stays the open one", async () => {
    await engine.createWorkspace(A.id, "Work");
    await engine.createWorkspace(B.id, "Home");
    expect(await outcome(upload("1.txt", A))).toBe("done");
    expect(await read(A)).toEqual(["1.txt: 1.txt"]);
    expect(await read(B)).toEqual([]);
    expect(await names()).toEqual([]);
    expect(await engine.readWorkspaceName()).toBe("Home");
  });

  it("goes there also when that Space was not opened since the Vault was unlocked", async () => {
    await engine.createWorkspace(A.id, "Work");
    await engine.createWorkspace(B.id, "Home");
    engine.lock();
    await engine.unlock("p");
    await engine.openWorkspace(B.id, true);
    expect(await outcome(upload("1.txt", A))).toBe("done");
    expect(await read(A)).toEqual(["1.txt: 1.txt"]);
    expect(await read(B)).toEqual([]);
    expect(await engine.readWorkspaceName()).toBe("Home");
  });

  it("is read back from there while another Space is open", async () => {
    await engine.createWorkspace(A.id, "Work");
    const { fileId } = await upload("1.txt");
    await engine.createWorkspace(B.id, "Home");
    const got: string[] = [];
    const sink = async (bytes: Uint8Array) => { got.push(new TextDecoder().decode(bytes)); };
    expect(await outcome(engine.downloadFileTo("root", fileId, sink, A.id))).toBe("done");
    expect(got).toEqual(["1.txt"]);
  });

  // What Retry does on the screen of another Space than the file's own.
  it.each([1, 2, 5])("goes there also after that Space was changed on another device meanwhile (%s times)", async (times) => {
    await engine.createWorkspace(A.id, "Work");
    await engine.createWorkspace(B.id, "Home");
    const api = server.apiFor("owner");
    const other = await client.openWorkspace(api, owner, A.id, { selfFounded: true });
    const elsewhere = Array.from({ length: times }, (_, i) => `other-${i}.txt`);
    for (const name of elsewhere) await client.uploadFileStreaming({ api, transport: server.transport, session: owner, ws: other }, "root", name, sourceOf(name));
    expect(await outcome(upload("1.txt", A))).toBe("done");
    expect(await read(A)).toEqual(["1.txt", ...elsewhere].map((n) => `${n}: ${n}`));
    expect(await read(B)).toEqual([]);
    expect(await engine.readWorkspaceName()).toBe("Home");
  });

  it("two files on their way into one Space do not get in each other's way when it is opened again in between", async () => {
    await engine.createWorkspace(A.id, "Work");
    const put = server.hold("putChunk");
    const first = outcome(upload("1.txt", A));
    await put.arrived;
    await engine.openWorkspace(A.id, true);
    expect(await outcome(upload("2.txt", A))).toBe("done");
    expect(await outcome(upload("3.txt", A))).toBe("done");
    put.release();
    expect(await first).toBe("done");
    expect(await names()).toEqual(["1.txt", "2.txt", "3.txt"]);
    expect(await read(A)).toHaveLength(3);
  });

  it("nor when it was being opened again all the while and that answers last", async () => {
    await engine.createWorkspace(A.id, "Work");
    const head = server.hold("getHead", true);
    const again = engine.openWorkspace(A.id, true);
    await head.arrived;
    expect(await outcome(upload("1.txt", A))).toBe("done");
    expect(await outcome(upload("2.txt", A))).toBe("done");
    head.release();
    await again;
    expect(await outcome(upload("3.txt", A))).toBe("done");
    expect(await names()).toEqual(["1.txt", "2.txt", "3.txt"]);
    expect(await read(A)).toHaveLength(3);
  });

  it("and none is sealed again because of it: the key is the same", async () => {
    await engine.createWorkspace(A.id, "Work");
    const put = server.hold("putChunk");
    const sending = outcome(upload("1.txt", A));
    await put.arrived;
    await engine.openWorkspace(A.id, true);
    server.calls.length = 0;
    put.release();
    expect(await sending).toBe("done");
    expect(server.calls).toEqual(["getHead", "commit"]);
  });
});

describe("locking the Vault while a file is on its way", () => {
  it("forgets the keys of every Space, not only of the open one", async () => {
    await engine.createWorkspace(A.id, "Work");
    const { fileId } = await upload("1.txt");
    await engine.createWorkspace(B.id, "Home");
    engine.lock();
    await engine.unlock("p");
    expect(await outcome(engine.downloadFileTo("root", fileId, async () => {}, A.id))).toBe("vault: no open Space");
  });

  it("stops that file: nothing is written after the lock, not even once the Vault is unlocked again", async () => {
    await engine.createWorkspace(A.id, "Work");
    const before = server.version(A.id);
    const put = server.hold("putChunk");
    const sending = outcome(upload("1.txt", A));
    await put.arrived;
    engine.lock();
    await engine.unlock("p");
    await engine.openWorkspace(A.id, true);
    put.release();
    expect(await sending).toBe("vault: locked");
    expect(server.version(A.id)).toBe(before);
    expect(await names()).toEqual([]);
  });

  it.each(["nothing", "chunkUploadUrl", "putChunk", "getHead"])("stops it where it is: no further step reaches the server (%s on its way)", async (step) => {
    await engine.createWorkspace(A.id, "Work");
    const held = step === "nothing" ? null : server.hold(step, true);
    const sending = outcome(upload("1.txt", A));
    await held?.arrived;
    engine.lock();
    server.calls.length = 0;
    held?.release();
    expect(await sending).toBe("vault: locked");
    expect(server.calls).toEqual([]);
  });

  it.each(["a new folder", "a deletion", "a new name", "an album folder", "an album deletion"])("stops every other change of a Space the same way (%s)", async (what) => {
    await engine.createWorkspace(A.id, "Work");
    const { fileId } = await upload("1.txt");
    const album = engine.albumOps!("me");
    await album.list("root");
    const before = server.version(A.id);
    const head = server.hold("getHead", true);
    const change: Record<string, () => Promise<unknown>> = {
      "a new folder": () => engine.createFolder("root", "New"),
      "a deletion": () => engine.deleteEntry("root", fileId),
      "a new name": () => engine.renameWorkspace("Other"),
      "an album folder": () => album.ensureFolder("root", "f1", "Folder"),
      "an album deletion": () => album.remove("root", fileId),
    };
    const writing = outcome(change[what]!());
    await head.arrived;
    engine.lock();
    server.calls.length = 0;
    head.release();
    expect(await writing).toBe("vault: locked");
    expect(server.calls).toEqual([]);
    expect(server.version(A.id)).toBe(before);
  });

  it("stops it also while its Space is still being opened for it", async () => {
    await engine.createWorkspace(A.id, "Work");
    const before = server.version(A.id);
    engine.lock();
    await engine.unlock("p");
    const head = server.hold("getHead");
    const sending = outcome(upload("1.txt", A));
    await Promise.race([head.arrived, sending]);
    engine.lock();
    await engine.unlock("p");
    head.release();
    expect(await sending).toBe("vault: locked");
    expect(server.version(A.id)).toBe(before);
  });

  it.each(["new", "written over"])("stops a file of the Vault album the same way (%s)", async (how) => {
    await engine.createWorkspace(A.id, "Work");
    const album = engine.albumOps!("me");
    const id = await album.upload("root", "index.json", new Uint8Array([1]));
    const [{ contentRef }] = await album.list("root");
    const before = server.version(A.id);
    const put = server.hold("putChunk");
    const writing = outcome(how === "new" ? album.upload("root", "more.json", new Uint8Array([2])) : album.update("root", id, new Uint8Array([2]), contentRef));
    await put.arrived;
    engine.lock();
    await engine.unlock("p");
    put.release();
    expect(await writing).toBe("vault: locked");
    expect(server.version(A.id)).toBe(before);
  });
});

describe("a member removed on another device", () => {
  let bob: Session;
  /** What Bob keeps after he is removed: the Space as he last opened it. */
  let bobSpace: Workspace;

  beforeEach(async () => {
    bob = await newSession();
    server.register(memberOf("bob", bob));
    await engine.createWorkspace(A.id, "Work");
    const other = await client.openWorkspace(server.apiFor("owner"), owner, A.id, { selfFounded: true });
    await client.grantAccess(server.apiFor("owner"), owner, other, "bob@example.com");
    bobSpace = await client.openWorkspace(server.apiFor("bob"), bob, A.id);
  });

  async function removeBobElsewhere() {
    const other = await client.openWorkspace(server.apiFor("owner"), owner, A.id, { selfFounded: true });
    await client.revokeAccess(server.apiFor("owner"), owner, other, { userId: "bob", ed25519Pub: memberOf("bob", bob).ed25519Pub });
  }

  /** What Bob's old key still opens in a folder, were the server to hand him everything. */
  async function openedByBob(folderId = "root") {
    const opened: string[] = [];
    const index = server.folder(A.id, folderId);
    if (index) await decryptFolderIndex(fromB64(index.ciphertext), bobSpace.wk, 1, A.id, folderId, index.indexVersion, bobSpace.wkVersion).then(() => opened.push("listing"), () => {});
    const api = server.apiFor("owner");
    const ws = await client.openWorkspace(api, owner, A.id, { selfFounded: true });
    for (const e of (await client.listFolder(api, owner, ws, folderId).catch(() => new Map<string, never>())).values() as Iterable<{ name: string; kind: string; meta: { record: string } }>) {
      if (e.kind !== "file") continue;
      const r = JSON.parse(e.meta.record) as { manifestCiphertext: string; version: number; fileId: string };
      await decryptFileManifest(fromB64(r.manifestCiphertext), bobSpace.wk, 1, A.id, r.fileId, r.version, "", bobSpace.wkVersion).then(() => opened.push(e.name), () => {});
    }
    return opened;
  }

  it("cannot read the file that was on its way, once the Space was opened again here", async () => {
    const put = server.hold("putChunk");
    const sending = outcome(upload("1.txt", A));
    await put.arrived;
    await removeBobElsewhere();
    await engine.openWorkspace(A.id, true);
    put.release();
    expect(await sending).toBe("done");
    expect(await read(A)).toEqual(["1.txt: 1.txt"]);
    expect(await openedByBob()).toEqual([]);
  });

  // Sealed, and about to be added to the folder: its head is being read, or the new one written.
  it.each(["getHead", "commit"])("cannot read it either when it was sealed just before that (%s on its way)", async (step) => {
    const put = server.hold("putChunk");
    const sending = outcome(upload("1.txt", A));
    await put.arrived;
    const next = server.hold(step);
    put.release();
    await next.arrived;
    await removeBobElsewhere();
    await engine.openWorkspace(A.id, true);
    next.release();
    expect(await sending).toBe("done");
    expect(await read(A)).toEqual(["1.txt: 1.txt"]);
    expect(await openedByBob()).toEqual([]);
  });

  it.each([
    "a file", "a file into an empty folder", "a file from the screen of another Space",
    "a new folder", "a new folder in an empty one", "a deletion", "a new name",
    "an album folder", "an album folder in an empty one", "an album file", "an album file written over", "an album deletion",
  ])("cannot read what is written after that, although this phone had the old key: %s", async (what) => {
    const { fileId } = await upload("0.txt");
    const { folderId } = await engine.createFolder("root", "New");
    const album = engine.albumOps!("me");
    const contentRef = (await album.list("root")).find((e) => e.id === fileId)!.contentRef;
    await removeBobElsewhere();
    const bytes = new Uint8Array([2]);
    const change: Record<string, () => Promise<unknown>> = {
      "a file": () => upload("1.txt"),
      "a file into an empty folder": () => upload("1.txt", A, folderId),
      "a file from the screen of another Space": async () => {
        await engine.createWorkspace(B.id, "Home");
        await upload("1.txt", A, folderId);
        await engine.openWorkspace(A.id, true);
      },
      "a new folder": () => engine.createFolder("root", "Newer"),
      "a new folder in an empty one": () => engine.createFolder(folderId, "Newer"),
      "a deletion": () => engine.deleteEntry("root", fileId),
      "a new name": () => engine.renameWorkspace("Renamed"),
      "an album folder": () => album.ensureFolder("root", "f1", "Folder"),
      "an album folder in an empty one": () => album.ensureFolder("f1", "f2", "Folder"),
      "an album file": () => album.upload("f1", "more.json", bytes),
      "an album file written over": () => album.update("root", fileId, bytes, contentRef),
      "an album deletion": () => album.remove("root", fileId),
    };
    const before = server.version(A.id);
    expect(await outcome(change[what]!())).toBe("done");
    expect(server.version(A.id)).toBe(before + 1);
    for (const id of server.folderIds(A.id)) {
      expect([id, await openedByBob(id)]).toEqual([id, []]);
      await read(A, id);
    }
    // And the Space goes on as before: the next member can be removed as well.
    expect(await engine.readWorkspaceName()).toBe(what === "a new name" ? "Renamed" : "Work");
    const other = await client.openWorkspace(server.apiFor("owner"), owner, A.id, { selfFounded: true });
    await client.grantAccess(server.apiFor("owner"), owner, other, "bob@example.com");
    await removeBobElsewhere();
    expect(await outcome(engine.listFolder(folderId))).toBe("done");
  });
});

describe("the top of a Space, where the web and desktop apps keep their files in a folder of another name", () => {
  /** As the web and desktop apps write: into the folder without a name. */
  async function fromWeb(name: string, text = name) {
    const api = server.apiFor("owner");
    const ws = await client.openWorkspace(api, owner, A.id, { selfFounded: true });
    await client.uploadFile({ api, transport: server.transport, session: owner, ws }, "", name, new TextEncoder().encode(text));
  }
  async function readBack(e: { id: string; folderId?: string }) {
    let text = "";
    await engine.downloadFileTo(e.folderId ?? "root", e.id, async (plain) => { text += new TextDecoder().decode(plain); });
    return text;
  }

  it("shows the files of both, sorted as one list, and opens every one of them", async () => {
    await engine.createWorkspace(A.id, "Work");
    await fromWeb("b-web.txt");
    await upload("a.txt");
    await upload("c.txt");
    const entries = await engine.listFolder("root");
    expect(entries.map((e) => e.name)).toEqual(["a.txt", "b-web.txt", "c.txt"]);
    for (const e of entries) expect(await readBack(e)).toBe(e.name);
    expect(await read(A, "root")).toEqual(["a.txt: a.txt", "c.txt: c.txt"]);
  });

  it("deletes the one that was meant when two have the same name", async () => {
    await engine.createWorkspace(A.id, "Work");
    await fromWeb("same.txt", "the web one");
    await upload("same.txt");
    for (const e of await engine.listFolder("root")) {
      if ((await readBack(e)) === "the web one") await engine.deleteEntry(e.folderId ?? "root", e.id);
    }
    expect(await read(A, "")).toEqual([]);
    expect(await read(A, "root")).toEqual(["same.txt: same.txt"]);
  });

  it("keeps other folders to themselves", async () => {
    await engine.createWorkspace(A.id, "Work");
    await fromWeb("web.txt");
    const { folderId } = await engine.createFolder("root", "Trip");
    expect(await names(folderId)).toEqual([]);
  });
});
