import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { FileItem } from "@/files/types";
import { currentSession, withCommit } from "@/offline/session";
import { addMusicListPin, inTransaction, listFiles, listMusicListPins, removeMusicListPins } from "@/offline/db";
import * as pins from "@/offline/pins";
import { useOfflineStore } from "@/offline/offlineStore";
import type { MusicItem } from "./api";

/**
 * "Save offline" for a playlist or music album: every song becomes an
 * ordinary offline file pin (src/offline/pins.ts), and music_list_pins in the
 * offline database remembers which list asked for which song.
 *
 * Pinning only queues a song; the offline sync downloads it. So the counts a
 * list shows come from what is actually on the phone (the offline store's
 * saved files), never from how many pins were made.
 *
 * Versions (ledger R4): Music rows carry no file version. A song's pin is a
 * file pin, and every sync run re-reads /api/files/:id for file pins, records
 * the server's current_version and re-downloads when it moved on. So the pin
 * is created with version 0 ("unknown") and the sync puts the real one in;
 * a song that already has a file row keeps the version recorded there, so
 * saving a list never makes a saved song look out of date.
 */

/** A Music row as the FileItem pinFile reads. */
export function musicItemToPinFile(item: MusicItem): FileItem {
  const ext = item.extension ? item.extension.toLowerCase() : null;
  // A Music row normally carries no lock mode: Music lists only songs the
  // caller can open. When one does, it is honoured, and canPin refuses it.
  const lock = (item as MusicItem & { lock_mode?: unknown }).lock_mode;
  return {
    id: item.file_id,
    name: item.name,
    size_bytes: item.size_bytes,
    mime_type: ext ? `audio/${ext}` : "application/octet-stream",
    extension: item.extension,
    created_at: item.added_at,
    updated_at: 0,
    current_version: 0,
    lock_mode: typeof lock === "string" ? lock : "none",
    share_count: 0,
    comment_count: 0,
  };
}

export type SaveFailureReason = "restricted" | "error";
export interface SaveListResult {
  /** Songs now pinned for this list (queued or already on the phone). */
  saved: number;
  /** Songs that could not be pinned; see `failures`. */
  failed: number;
  failures: { fileId: string; reason: SaveFailureReason }[];
}

/**
 * Pin every song of a list, as one batch (pins.pinFiles: one commit, one
 * store refresh, one sync). Songs that cannot be pinned are counted, never
 * thrown: a restricted song is "restricted", anything else (a full disk, a
 * database error) is "error". A song already pinned (from Files or another
 * list) keeps its pin as it is and is only recorded as held by this list.
 */
export async function saveListOffline(ws: string, list: { id: string }, items: readonly MusicItem[]): Promise<SaveListResult> {
  const result: SaveListResult = { saved: 0, failed: 0, failures: [] };
  const fail = (fileId: string, reason: SaveFailureReason) => {
    result.failed += 1;
    result.failures.push({ fileId, reason });
  };
  const s = currentSession();
  if (!s) {
    for (const it of items) fail(it.file_id, "error");
    return result;
  }
  // A song with a file row already keeps the version recorded there.
  const known = new Map<string, { v: number; at: number }>();
  for (const r of await listFiles(s).catch(() => [])) known.set(r.file_id, { v: r.remote_version, at: r.updated_at });
  const files = items.map((it) => {
    const f = musicItemToPinFile(it);
    const k = known.get(f.id);
    if (k) {
      f.current_version = k.v;
      f.updated_at = k.at;
    }
    return f;
  });
  const r = await pins.pinFiles(files, ws);
  for (const f of r.failed) fail(f.id, f.reason);
  const rows = [
    ...r.pinned.map((file_id) => ({ list_id: list.id, file_id, owns_pin: 1 })),
    ...r.existing.map((file_id) => ({ list_id: list.id, file_id, owns_pin: 0 })),
  ];
  try {
    await withCommit(s, () => inTransaction(s, async () => {
      for (const row of rows) await addMusicListPin(s, row);
    }));
    result.saved = rows.length;
  } catch {
    for (const row of rows) fail(row.file_id, "error");
  }
  await useMusicListPinStore.getState().load();
  return result;
}

/**
 * Stop keeping a list offline. A song's pin goes only when this list's save
 * created it and no other list holds the song; songs pinned from Files, or
 * held by another list, stay. Local and immediate, like unpin.
 *
 * Which songs the list held comes from music_list_pins, not from `items`: a
 * song removed from the list since it was saved is let go too.
 */
export async function removeListOffline(listId: string, _items?: readonly MusicItem[]): Promise<void> {
  const s = currentSession();
  if (!s) return;
  let drop: string[] = [];
  await withCommit(s, async () => {
    drop = await removeMusicListPins(s, listId);
  });
  await pins.unpinFiles(drop);
  await useMusicListPinStore.getState().load();
}

/** Which songs each list keeps offline, mirrored from music_list_pins. */
interface MusicListPinState {
  byList: Record<string, string[]>;
  load(): Promise<void>;
  reset(): void;
}

export const useMusicListPinStore = create<MusicListPinState>((set) => ({
  byList: {},
  load: async () => {
    const s = currentSession();
    if (!s) {
      set({ byList: {} });
      return;
    }
    try {
      const byList: Record<string, string[]> = {};
      for (const r of await listMusicListPins(s)) (byList[r.list_id] ??= []).push(r.file_id);
      set({ byList });
    } catch {
      // A database that will not open leaves the last good picture.
    }
  },
  reset: () => set({ byList: {} }),
}));

/**
 * Keep the list-pin mirror current. Reloads whenever the offline store's pins
 * change (a pin, an unpin, Remove all, a sign-out), which is when a row here
 * can have become stale.
 */
export function useMusicListPins(): Record<string, string[]> {
  const pinsNow = useOfflineStore((st) => st.pins);
  useEffect(() => { void useMusicListPinStore.getState().load(); }, [pinsNow]);
  return useMusicListPinStore((st) => st.byList);
}

/**
 * A list is downloaded when it holds songs offline and every one of them is
 * on the phone. Built from the rows alone (no list items are fetched), so a
 * song added to the list after it was saved is not counted until the list
 * page saves it too.
 */
export function isListDownloaded(fileIds: readonly string[] | undefined, savedFileIds: ReadonlySet<string>): boolean {
  if (!fileIds || fileIds.length === 0) return false;
  return fileIds.every((id) => savedFileIds.has(id));
}

/** How much of a list is on this phone right now. */
export function useListOfflineStatus(items: readonly MusicItem[]): { saved: number; total: number; bytes: number } {
  const savedIds = useOfflineStore((st) => st.savedFileIds);
  return useMemo(() => {
    let saved = 0;
    let bytes = 0;
    for (const it of items) {
      if (!savedIds.has(it.file_id)) continue;
      saved += 1;
      bytes += it.size_bytes;
    }
    return { saved, total: items.length, bytes };
  }, [items, savedIds]);
}
