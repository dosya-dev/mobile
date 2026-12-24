import type { QueryClient } from "@tanstack/react-query";
import { useViewerList } from "@/viewer/viewerStore";

/**
 * Files were moved, renamed, deleted, restored or added by this app: nothing
 * kept from before may be taken for the present state.
 *
 * The listings are read again and waited for. A file's own record ("file") is
 * only marked: it names the other half of a Live Photo, and the change may
 * have been to that other half, so no list of ids says which records are
 * wrong. Marking costs no request. Only a record that is on screen is read
 * again, one or two however many files the change was about.
 *
 * `gone` are files that are in the trash now: their screen is about to close,
 * and reading them would turn it into "Couldn't load this file" first.
 */
export async function markFilesChanged(qc: QueryClient, gone: readonly string[] = []): Promise<void> {
  useViewerList.getState().markChanged();
  const listings = Promise.all([
    qc.invalidateQueries({ queryKey: ["files"] }),
    qc.invalidateQueries({ queryKey: ["library"] }),
  ]);
  void qc.invalidateQueries({ queryKey: ["file"], refetchType: "none" });
  // An answer still on its way to a closed screen was asked for before the
  // change. Stopping it puts the record back as it was, so it is marked again.
  await qc.cancelQueries({ queryKey: ["file"], type: "inactive" });
  void qc.invalidateQueries({ queryKey: ["file"], refetchType: "none" });
  void qc.refetchQueries({ queryKey: ["file"], type: "active", predicate: (q) => !gone.includes(String(q.queryKey[1])) });
  await listings;
}
