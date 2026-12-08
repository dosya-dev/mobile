import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { listLibrary, type LibraryKind, type LibraryScope, type LibrarySort } from "./api";

/** True when a scope narrows anything; an empty scope is the plain library. */
function hasScope(scope: LibraryScope | undefined): scope is LibraryScope {
  return !!scope && (!!scope.archived || !!scope.filter || !!scope.albumId);
}

/**
 * The one definition of a library query: key, fetch and paging. Every observer
 * of a library key must use it - observers on one key share a single Query, and
 * the last observer to run setOptions decides the queryFn an invalidate refetches
 * with, so a second observer with a different (or stub) queryFn would replace
 * the real fetch for everyone.
 */
export function libraryQueryOptions(workspaceId: string | null, kind: LibraryKind, sort: LibrarySort = "taken_desc", q = "", scope?: LibraryScope) {
  // A scope (Album's archive views, photo chips, an album's items) adds one
  // trailing key part; without one the key is exactly what it always was, so
  // the Files library and its total keep sharing their Query.
  const scoped = hasScope(scope);
  const part = scoped ? [{ archived: scope.archived ?? null, filter: scope.filter ?? null, albumId: scope.albumId ?? null }] : [];
  return infiniteQueryOptions({
    queryKey: ["library", workspaceId, kind, sort, q, ...part],
    enabled: !!workspaceId,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => listLibrary({ workspaceId: workspaceId as string, kind, cursor: pageParam, sort, q, ...(scoped ? { scope } : {}) }),
    // `next_cursor` decides - never a page's length; a page can be shorter than the limit and still have a cursor.
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
}

export function useLibrary(workspaceId: string | null, kind: LibraryKind, sort: LibrarySort = "taken_desc", q = "", scope?: LibraryScope) {
  return useInfiniteQuery(libraryQueryOptions(workspaceId, kind, sort, q, scope));
}

/**
 * The library's total for a kind, read from the first page of the same query
 * LibraryBrowser runs (same options, so no extra fetch: this observer is
 * disabled and only follows the cache, and it carries the real queryFn so it
 * cannot replace LibraryBrowser's). null until that page has arrived, and null
 * outside a library view.
 */
export function useLibraryTotal(workspaceId: string | null, kind: LibraryKind | null, sort: LibrarySort = "taken_desc"): number | null {
  const q = useInfiniteQuery({ ...libraryQueryOptions(workspaceId, kind ?? "photos", sort), enabled: false });
  if (!kind) return null;
  const total = q.data?.pages[0]?.total;
  return typeof total === "number" ? total : null;
}
