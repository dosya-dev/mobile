import { useCallback, useEffect, useState } from "react";

/**
 * Sticky section headers for a FlashList, handed over only once the rows they
 * belong to have been laid out.
 *
 * FlashList 2 picks the stuck header when its indices change and then only on
 * scroll. Before the rows are measured, later headers all sit at y 0, so it
 * picked the LAST one: Album > Photos showed "November" stuck over the real
 * first header, "December". So the indices go in after the first layout
 * (`onLoad`), and again as a fresh array two frames after every change (a
 * filter, the next page), which makes it pick again with real positions.
 */
export function useStickyHeaders(headers: number[]): { stickyHeaderIndices: number[] | undefined; onLoad: () => void } {
  const [stuck, setStuck] = useState<number[] | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const onLoad = useCallback(() => setLoaded(true), []);

  useEffect(() => {
    if (!loaded) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setStuck([...headers]));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [headers, loaded]);

  return { stickyHeaderIndices: stuck, onLoad };
}
