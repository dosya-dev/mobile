// What the ring shows moving around it: the user's own files, as small tiles.
import { useEffect, useMemo, useState } from "react";
import * as MediaLibrary from "expo-media-library";
import { useUploadStore } from "@/upload/store";
import type { UploadItem } from "@/upload/types";
import type { EngineStatus } from "./engineStatus";

export type RingFileKind = "photo" | "video" | "pdf" | "doc";
export interface RingFile { key: string; kind: RingFileKind; uri: string | null }

/**
 * One motion per state, so a glance tells them apart:
 * checking - files circle the ring and get ticked, nothing goes in;
 * uploading - files fly into the ring;
 * waiting - files stand still, dimmed.
 */
export type RingFilesMode = "none" | "checking" | "uploading" | "waiting";

export const RING_FILES_MAX = 6;
/**
 * How many files the ring draws from. It shows only a few at a time but keeps
 * bringing new ones in, so a run never looks like the same six photos on a
 * loop (1.2.1 TestFlight report).
 */
export const RING_POOL_MAX = 48;

export function ringFilesMode(status: EngineStatus, running: boolean): RingFilesMode {
  // Stopped by the user with files left: they stay in view, parked, so the
  // ring shows there is still something to continue.
  if (status === "stopped") return "waiting";
  if (!running) return "none";
  if (status === "scanning" || status === "resuming") return "checking";
  if (status === "holding" || status === "cooling") return "waiting";
  return "uploading";
}

export function ringFileKind(mime: string | null | undefined, name?: string | null): RingFileKind {
  const m = (mime ?? "").toLowerCase();
  if (m.startsWith("image/")) return "photo";
  if (m.startsWith("video/")) return "video";
  if (m === "application/pdf" || (name ?? "").toLowerCase().endsWith(".pdf")) return "pdf";
  return "doc";
}

/** The backup items that are moving or about to, oldest first. */
export function liveBackupItems(items: UploadItem[], max = RING_FILES_MAX): UploadItem[] {
  const out: UploadItem[] = [];
  for (const i of items) {
    if (!i.id.startsWith("bk_")) continue;
    if (i.status !== "uploading" && i.status !== "queued") continue;
    out.push(i);
    if (out.length === max) break;
  }
  return out;
}

async function recentLibraryFiles(): Promise<RingFile[]> {
  try {
    const page = await MediaLibrary.getAssetsAsync({
      first: RING_POOL_MAX,
      mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
      sortBy: [[MediaLibrary.SortBy.creationTime, false]],
    });
    const files = page.assets.map((a) => ({
      key: `lib:${a.id}`,
      kind: a.mediaType === MediaLibrary.MediaType.video ? ("video" as const) : ("photo" as const),
      uri: a.uri,
    }));
    // Mixed up, so a burst of near-identical shots does not come round together.
    for (let i = files.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [files[i], files[j]] = [files[j], files[i]];
    }
    return files;
  } catch {
    // No access, or the library is unreadable: the ring simply shows no files.
    return [];
  }
}

/**
 * The files for the current mode. Uploading and waiting show the items that
 * are really in the queue; checking - and an upload the OS runs for us, which
 * has no items in the store - shows the newest of the library.
 */
export function useRingFiles(mode: RingFilesMode): RingFile[] {
  // A string, so the store's per-progress updates do not re-render the ring:
  // it changes only when the set of live items does.
  const liveKey = useUploadStore((s) => liveBackupItems(s.items, RING_POOL_MAX).map((i) => i.id).join("|"));
  const live = useMemo(
    () => liveBackupItems(useUploadStore.getState().items, RING_POOL_MAX).map((i) => ({ key: i.id, kind: ringFileKind(i.mime, i.name), uri: i.uri || null })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveKey],
  );
  const active = mode !== "none";
  const needLibrary = active && (mode === "checking" || live.length === 0);
  const [library, setLibrary] = useState<RingFile[]>([]);
  useEffect(() => {
    if (!needLibrary) return;
    let alive = true;
    void recentLibraryFiles().then((files) => { if (alive) setLibrary(files); });
    return () => { alive = false; };
  }, [needLibrary]);

  if (!active) return EMPTY;
  if (mode === "checking") return library;
  return live.length > 0 ? live : library;
}

const EMPTY: RingFile[] = [];
