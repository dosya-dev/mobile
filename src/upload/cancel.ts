import { useUploadStore } from "./store";

/**
 * The upload was cancelled while it was on its way. Never shown: whoever
 * cancelled it has already taken the item off the queue.
 */
export class UploadCancelledError extends Error {
  constructor() {
    super("Upload cancelled");
    this.name = "UploadCancelledError";
  }
}

/**
 * The time the upload had is over with parts still to send. Not a failure of
 * the file: the parts that are up stay up, and the next try goes on from them.
 */
export class UploadWindowClosedError extends Error {
  constructor() {
    super("The window closed before the upload finished");
    this.name = "UploadWindowClosedError";
  }
}

/**
 * A signal that fires when an item leaves the queue. Stop on the Backup screen
 * and signing out remove items whose bytes are still on their way, and the
 * transfer has to end with the row. Call `done` once the upload has settled:
 * from then on a removed row is only tidied away.
 */
export function watchRemoval(id: string): { signal: AbortSignal; done: () => void } {
  const abort = new AbortController();
  const done = useUploadStore.subscribe((s) => {
    if (s.items.some((i) => i.id === id)) return;
    abort.abort();
    done(); // nothing left to watch
  });
  return { signal: abort.signal, done };
}
