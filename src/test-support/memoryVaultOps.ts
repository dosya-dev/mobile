import { StaleWriteError, type VaultFileOps, type VaultFolderEntry } from "@/vault/album/store.generated";

/**
 * An in-memory Space for the Vault album tests: folders of entries with
 * contentRefs that move on every write, and a log of every call.
 */
export function createMemoryVaultOps(opts: { writable?: boolean; me?: string } = {}) {
  const folders = new Map<string, Map<string, VaultFolderEntry & { bytes?: Uint8Array }>>();
  const calls: string[] = [];
  let n = 0;
  const ref = () => (++n).toString(16).padStart(64, "0");
  const folder = (id: string) => {
    let f = folders.get(id);
    if (!f) { f = new Map(); folders.set(id, f); }
    return f;
  };
  const state = { writable: opts.writable ?? true };

  const ops: VaultFileOps = {
    async list(folderId) {
      calls.push(`list:${folderId}`);
      return [...(folders.get(folderId)?.values() ?? [])].map(({ id, name, kind, contentRef, timestamp }) => ({ id, name, kind, contentRef, timestamp }));
    },
    async ensureFolder(parentId, folderId, name) {
      calls.push(`ensureFolder:${folderId}`);
      if (!folder(parentId).has(folderId)) folder(parentId).set(folderId, { id: folderId, name, kind: "folder", contentRef: "", timestamp: Date.now() });
    },
    async upload(folderId, name, bytes) {
      calls.push(`upload:${folderId}:${name}`);
      const id = `e${++n}`;
      folder(folderId).set(id, { id, name, kind: "file", contentRef: ref(), timestamp: Date.now(), bytes: bytes.slice() });
      return id;
    },
    async update(folderId, entryId, bytes, expectRef) {
      calls.push(`update:${folderId}:${entryId}`);
      const e = folders.get(folderId)?.get(entryId);
      if (!e || e.contentRef !== expectRef) throw new StaleWriteError();
      e.bytes = bytes.slice();
      e.contentRef = ref();
    },
    async download(folderId, entryId) {
      calls.push(`download:${folderId}:${entryId}`);
      const b = folders.get(folderId)?.get(entryId)?.bytes;
      if (!b) throw new Error("no such file");
      return b.slice();
    },
    async remove(folderId, entryId) {
      calls.push(`remove:${folderId}:${entryId}`);
      folders.get(folderId)?.delete(entryId);
    },
    canWrite: () => state.writable,
    me: () => opts.me ?? "u1",
  };

  /** Put a plain file in the Space (a photo the person uploaded), outside the call log. */
  function addFile(folderId: string, id: string, name: string, timestamp = 1_700_000_000_000) {
    folder(folderId).set(id, { id, name, kind: "file", contentRef: ref(), timestamp, bytes: new Uint8Array([1]) });
  }
  function addFolder(parentId: string, id: string, name: string) {
    folder(parentId).set(id, { id, name, kind: "folder", contentRef: "", timestamp: 1 });
  }
  const mutating = () => calls.filter((c) => /^(ensureFolder|upload|update|remove):/.test(c));
  return { ops, calls, folders, state, addFile, addFolder, mutating };
}
