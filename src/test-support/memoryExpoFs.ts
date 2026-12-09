/**
 * An in-memory stand-in for expo-file-system's object API (File, Directory,
 * Paths), enough for the Vault album code under jest:
 *
 *   jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());
 *
 * `__files` maps a full uri to its bytes; directories are implied by the
 * files under them plus `__dirs`.
 */
export function createMemoryExpoFs() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const join = (base: string, name?: string) => (name === undefined ? base : `${base.replace(/\/$/, "")}/${name}`);
  const uriOf = (x: unknown) => (typeof x === "string" ? x : (x as { uri: string }).uri);

  class File {
    uri: string;
    constructor(base: unknown, name?: string) {
      this.uri = join(uriOf(base), name);
    }
    get name() {
      return this.uri.split("/").pop() ?? "";
    }
    get exists() {
      return files.has(this.uri);
    }
    get size() {
      return files.get(this.uri)?.length ?? 0;
    }
    create(opts?: { overwrite?: boolean }) {
      if (files.has(this.uri) && !opts?.overwrite) throw new Error("exists");
      files.set(this.uri, new Uint8Array(0));
    }
    write(content: string | Uint8Array) {
      files.set(this.uri, typeof content === "string" ? Uint8Array.from(content, (c) => c.charCodeAt(0) & 0xff) : content.slice());
    }
    async bytes() {
      const b = files.get(this.uri);
      if (!b) throw new Error(`missing ${this.uri}`);
      return b.slice();
    }
    delete() {
      if (!files.delete(this.uri)) throw new Error(`missing ${this.uri}`);
    }
    copy(dest: { uri: string }) {
      const b = files.get(this.uri);
      if (!b) throw new Error(`missing ${this.uri}`);
      files.set(dest.uri, b.slice());
    }
    move(dest: { uri: string }) {
      const b = files.get(this.uri);
      if (!b) throw new Error(`missing ${this.uri}`);
      files.delete(this.uri);
      files.set(dest.uri, b);
      this.uri = dest.uri;
    }
    open() {
      const uri = this.uri;
      const handle = {
        offset: 0 as number | null,
        readBytes(length: number) {
          const b = files.get(uri) ?? new Uint8Array(0);
          const at = handle.offset ?? 0;
          const out = b.slice(at, at + length);
          handle.offset = at + out.length;
          return out;
        },
        writeBytes(bytes: Uint8Array) {
          const b = files.get(uri) ?? new Uint8Array(0);
          const next = new Uint8Array(b.length + bytes.length);
          next.set(b);
          next.set(bytes, b.length);
          files.set(uri, next);
        },
        close() {},
      };
      return handle;
    }
  }

  class Directory {
    uri: string;
    constructor(base: unknown, name?: string) {
      this.uri = join(uriOf(base), name).replace(/\/$/, "");
    }
    get exists() {
      if (dirs.has(this.uri)) return true;
      for (const k of files.keys()) if (k.startsWith(`${this.uri}/`)) return true;
      return false;
    }
    create() {
      dirs.add(this.uri);
    }
    delete() {
      dirs.delete(this.uri);
      for (const k of [...files.keys()]) if (k.startsWith(`${this.uri}/`)) files.delete(k);
    }
    list() {
      const out: File[] = [];
      for (const k of files.keys()) {
        if (!k.startsWith(`${this.uri}/`)) continue;
        if (k.slice(this.uri.length + 1).includes("/")) continue;
        out.push(new File(k));
      }
      return out;
    }
  }

  return { File, Directory, Paths: { cache: { uri: "file:///cache/" } }, __files: files, __dirs: dirs };
}
