import { listFiles } from "@/files/api";
import { fileKind } from "@/files/format";
import type { FileItem, FolderItem } from "@/files/types";

export interface BrowseLevel {
  folders: FolderItem[];
  audioFiles: FileItem[];
}

/**
 * One CarPlay list level: a folder's direct children, files filtered to
 * playable audio. Folders are shown regardless of what they contain — whether
 * a folder holds audio isn't knowable without a recursive scan, and CarPlay
 * pushes one level at a time just like this call does.
 */
export async function listBrowseLevel(workspaceId: string, folderId: string | null): Promise<BrowseLevel> {
  const page = await listFiles({ workspaceId, folderId, perPage: 100 });
  const audioFiles = page.files.filter(
    (f: FileItem) => fileKind(f.mime_type, f.extension) === "audio" && f.lock_mode === "none",
  );
  return { folders: page.folders, audioFiles };
}

export interface DeepAudioFile {
  file: FileItem;
  /** Path of the subfolders below the start folder, "" for a direct child. */
  path: string;
}

export interface DeepBrowseLevel {
  audioFiles: DeepAudioFile[];
  /** True when the walk stopped at a cap, so some audio deeper down is not listed. */
  truncated: boolean;
}

const DEEP_MAX_FILES = 200;
const DEEP_MAX_LISTINGS = 30;

/**
 * Every playable audio file under a folder, subfolders included, in a single
 * flat list. CarPlay only allows a few screens on its stack, so the deepest
 * screen a driver can reach shows the whole subtree instead of folder rows that
 * could not be opened. Breadth-first so shallow files come before deep ones;
 * capped so a huge tree cannot keep the head unit waiting.
 */
export async function listBrowseLevelDeep(workspaceId: string, folderId: string): Promise<DeepBrowseLevel> {
  const queue: Array<{ id: string; path: string }> = [{ id: folderId, path: "" }];
  const audioFiles: DeepAudioFile[] = [];
  let listings = 0;
  while (queue.length > 0) {
    if (listings >= DEEP_MAX_LISTINGS || audioFiles.length >= DEEP_MAX_FILES) {
      return { audioFiles, truncated: true };
    }
    const next = queue.shift()!;
    listings += 1;
    const level = await listBrowseLevel(workspaceId, next.id);
    for (const file of level.audioFiles) {
      if (audioFiles.length >= DEEP_MAX_FILES) return { audioFiles, truncated: true };
      audioFiles.push({ file, path: next.path });
    }
    for (const sub of level.folders) {
      queue.push({ id: sub.id, path: next.path ? `${next.path} / ${sub.name}` : sub.name });
    }
  }
  return { audioFiles, truncated: false };
}
