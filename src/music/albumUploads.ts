import { useUploadStore } from "@/upload/store";

/**
 * Songs are added to an album in the order the person picked them, but uploads
 * finish in any order. Each pick owns a slot; a slot resolves to a file id or
 * to null (failed, skipped). Only the resolved PREFIX is flushed, so a song
 * that finishes early waits for the ones picked before it.
 */
export function createOrderedAdder(count: number, add: (fileIds: string[]) => Promise<unknown>) {
  const slots: Array<string | null | undefined> = new Array(count).fill(undefined);
  let flushed = 0;
  let chain: Promise<void> = Promise.resolve();
  let addFailed = false;
  return {
    resolve(index: number, fileId: string | null) {
      if (index < 0 || index >= count || slots[index] !== undefined) return;
      slots[index] = fileId;
      const ids: string[] = [];
      while (flushed < count && slots[flushed] !== undefined) {
        const v = slots[flushed++];
        if (v) ids.push(v);
      }
      if (ids.length > 0) chain = chain.then(() => add(ids)).then(() => undefined, () => { addFailed = true; });
    },
    /** Resolves once every flush started so far has finished. */
    idle: () => chain.then(() => ({ addFailed })),
  };
}

export interface AlbumSlot { fileId?: string; uploadId?: string }

/**
 * Follow the upload store for an album's songs (and its cover) until each one
 * is done or has failed. It lives outside any screen, so leaving the New album
 * page does not stop the songs from being added.
 */
export function watchAlbumUploads(o: {
  slots: AlbumSlot[];
  coverUploadId?: string | null;
  add: (fileIds: string[]) => Promise<unknown>;
  onCover?: (fileId: string | null) => Promise<void> | void;
  onFinished?: (r: { failedUploads: number; addFailed: boolean }) => void;
}): { stop: () => void } {
  const adder = createOrderedAdder(o.slots.length, o.add);
  const pending = new Map<string, number>();
  let failedUploads = 0;
  o.slots.forEach((s, i) => {
    if (s.fileId) adder.resolve(i, s.fileId);
    else if (s.uploadId) pending.set(s.uploadId, i);
    else adder.resolve(i, null);
  });
  let cover = o.coverUploadId ?? null;
  let coverWork: Promise<void> = Promise.resolve();
  let finished = false;
  let unsub: () => void = () => undefined;

  const settle = () => {
    if (finished) return;
    const items = useUploadStore.getState().items;
    const outcome = (id: string): string | null | undefined => {
      const it = items.find((x) => x.id === id);
      if (!it || it.status === "error") return null; // refused before queueing, or failed
      if (it.status === "done") return it.fileId || null;
      return undefined;
    };
    for (const [uid, idx] of [...pending]) {
      const r = outcome(uid);
      if (r === undefined) continue;
      pending.delete(uid);
      if (!r) failedUploads += 1;
      adder.resolve(idx, r);
    }
    if (cover) {
      const r = outcome(cover);
      if (r !== undefined) {
        cover = null;
        coverWork = Promise.resolve(o.onCover?.(r)).catch(() => undefined);
      }
    }
    if (pending.size === 0 && !cover) {
      finished = true;
      unsub();
      void Promise.all([adder.idle(), coverWork]).then(([a]) => o.onFinished?.({ failedUploads, addFailed: a.addFailed }));
    }
  };

  unsub = useUploadStore.subscribe(settle);
  settle();
  return { stop: () => { finished = true; unsub(); } };
}
