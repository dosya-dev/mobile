/** The API takes at most this many ids per request. */
export const MAX_IDS_PER_REQUEST = 500;

/**
 * Runs `call` over `ids` in sequential requests of at most 500 and adds up
 * the counts it returns. The first failure stops the run and is thrown; the
 * chunks before it stay done.
 */
export async function inChunks(ids: readonly string[], call: (chunk: string[]) => Promise<number>): Promise<number> {
  let total = 0;
  for (let i = 0; i < ids.length; i += MAX_IDS_PER_REQUEST) {
    total += await call(ids.slice(i, i + MAX_IDS_PER_REQUEST));
  }
  return total;
}
