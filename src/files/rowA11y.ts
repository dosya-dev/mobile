import type { AccessibilityActionEvent, AccessibilityActionInfo } from "react-native";
import type { useT } from "@/lib/i18n";
import type { OfflineBadgeState } from "@/offline/ui/offlineState";
import { formatBytes, formatDate, kindLabel } from "./format";
import type { FileItem, FolderItem } from "./types";

type T = ReturnType<typeof useT>;

/**
 * Screen-reader wiring shared by the file and folder rows and grid tiles.
 *
 * A row is one Pressable, so whatever sits inside it (the more button, the
 * lock and link marks, the swipe buttons) is either hidden or merged into a
 * single element by VoiceOver and TalkBack. Everything a sighted user can see
 * or reach on the row is therefore spoken in the row's label and offered as a
 * custom action on the row itself.
 */

function offlineWord(state: OfflineBadgeState | null, t: T): string | null {
  if (state === "saved") return t("offline.label.availableOffline");
  if (state === "transferring") return t("offline.label.downloadingForOffline");
  if (state === "update_pending") return t("offline.label.offlineUpdatePending");
  return null;
}

// The same test as lock.ts isKnownLocked, inlined: lock.ts pulls in the auth
// store and the API client, which a row has no other reason to load.
const locked = (mode: string | null | undefined) => mode === "view_only" || mode === "full_lock";

const join = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(", ");

/** Name, kind, size, date, then whatever marks the row shows. */
export function fileRowLabel(file: FileItem, opts: { offline: OfflineBadgeState | null; extra?: string | null }, t: T): string {
  return join([
    file.name,
    kindLabel(file.mime_type, file.extension),
    formatBytes(file.size_bytes),
    formatDate(file.created_at),
    opts.extra,
    locked(file.lock_mode) && t("files.status.locked"),
    !!file.is_hidden && t("files.label.hidden"),
    file.share_count > 0 && t("files.label.shared"),
    offlineWord(opts.offline, t),
  ]);
}

/** Name, "Folder", item count, then whatever marks the row shows. */
export function folderRowLabel(folder: FolderItem, opts: { offline: OfflineBadgeState | null }, t: T): string {
  return join([
    folder.name,
    t("common.label.folder"),
    t("common.label.item", { count: folder.file_count }),
    folder.lock_mode !== "none" && t("files.status.locked"),
    !!folder.is_hidden && t("files.label.hidden"),
    offlineWord(opts.offline, t),
  ]);
}

export interface RowActionHandlers {
  onPress: () => void;
  onMore?: () => void;
  /** Selection mode is on: activating toggles, and select reads as select/deselect. */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  /** Starts selection mode with this item (the swipe-right Select). */
  onSelect?: () => void;
  /** The swipe-left Delete. */
  onDelete?: () => void;
}

/**
 * The custom actions for one row or tile, and the handler that runs them.
 * Only actions the row can actually perform are listed.
 */
export function rowActions(h: RowActionHandlers, t: T): {
  accessibilityActions: AccessibilityActionInfo[];
  onAccessibilityAction: (e: AccessibilityActionEvent) => void;
} {
  const actions: AccessibilityActionInfo[] = [{ name: "activate" }];
  if (h.selectable) {
    if (h.onToggleSelect) actions.push({ name: "select", label: h.selected ? t("files.action.deselect") : t("files.action.select") });
  } else {
    if (h.onMore) actions.push({ name: "more", label: t("files.action.moreActions") });
    if (h.onSelect) actions.push({ name: "select", label: t("files.action.select") });
    if (h.onDelete) actions.push({ name: "delete", label: t("common.delete") });
  }
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    switch (e.nativeEvent.actionName) {
      case "activate":
        (h.selectable ? h.onToggleSelect : h.onPress)?.();
        return;
      case "more":
        h.onMore?.();
        return;
      case "select":
        (h.selectable ? h.onToggleSelect : h.onSelect)?.();
        return;
      case "delete":
        h.onDelete?.();
        return;
    }
  };
  return { accessibilityActions: actions, onAccessibilityAction };
}
