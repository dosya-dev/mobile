import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Pull-to-refresh state that is on only for a pull.
 *
 * `refreshing={query.isRefetching}` also spins for every refetch the app
 * starts by itself: on launch, on returning to the screen, after an upload.
 * The list was already showing its saved rows, so the spinner read as "still
 * loading" for a couple of seconds on every cold start. A background refetch
 * needs no announcement; the rows simply update.
 */
export function usePullRefresh(refetch: () => Promise<unknown>): { refreshing: boolean; onRefresh: () => void } {
  const [refreshing, setRefreshing] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const latest = useRef(refetch);
  latest.current = refetch;
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    const done = () => { if (alive.current) setRefreshing(false); };
    let run: Promise<unknown>;
    try {
      run = Promise.resolve(latest.current());
    } catch {
      done();
      return;
    }
    // A failed refetch stops the spinner too; the screen shows its own error state.
    run.then(done, done);
  }, []);
  return { refreshing, onRefresh };
}
