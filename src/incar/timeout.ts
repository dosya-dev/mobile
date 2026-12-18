/** Thrown when a CarPlay fetch takes longer than the head unit should wait. */
export class BrowseTimeoutError extends Error {
  constructor(ms: number) {
    super(`CarPlay gave up after ${ms} ms`);
    this.name = "BrowseTimeoutError";
  }
}

/**
 * The car screen must never sit on a spinner for as long as the OS is willing
 * to wait on a socket (a QUIC handshake was seen to hang 96 s before failing).
 * The underlying request keeps running and may still fill a cache; the screen
 * just stops waiting for it.
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BrowseTimeoutError(ms)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
