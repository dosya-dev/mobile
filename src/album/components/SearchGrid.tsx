// Album search's grid pieces, shared by /album/search and
// /album/search-place/[key]: the Library's photo and video tiles with the
// Archived badge, the cells for a ranked run (no month headers) or for month
// groups, and the note about the AI content part. Mirrors the web's
// components/album/photo-search.tsx and pages/album/search-place.tsx.
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { formatDateWith } from "@/lib/format-locale";
import { fileKind } from "@/files/format";
import { PhotoTile, VideoTile, libraryCells, type LibraryCell } from "@/library/LibraryBrowser";
import type { MonthGroup } from "@/library/grouping";
import type { LibraryItem } from "@/library/api";
import type { SearchContent, SearchItem } from "@/album/api";

export const SEARCH_COLUMNS = 3;
const GUTTER = 2;
const TILE_CELL = { flexDirection: "row", padding: GUTTER / 2 } as const;
const noop = () => {};

const isVideo = (f: LibraryItem) => fileKind(f.mime_type, f.extension) === "video";

/** The cells of a ranked run of hits: one per file, then blanks to fill the last row. No headers. */
export function rankedCells(items: SearchItem[], columns: number = SEARCH_COLUMNS): LibraryCell[] {
  return libraryCells([{ key: "search", label: "", count: items.length, files: items }], columns).cells.filter((c) => c.t !== "header");
}

/**
 * A photo's taken time is the camera's wall clock written as UTC, a video's a
 * real instant (the web's takenIsWallClockOf rule for the mixed feed).
 */
function wallClock(f: LibraryItem): boolean {
  const flag = (f as { taken_is_wall_clock?: unknown }).taken_is_wall_clock;
  if (flag !== undefined && flag !== null) return !!flag;
  return !isVideo(f);
}

/** Consecutive items of the same month, newest first as loaded, each with its "June 2024" label. */
export function monthGroupsOf(items: LibraryItem[]): MonthGroup[] {
  const groups: MonthGroup[] = [];
  for (const f of items) {
    const utc = wallClock(f);
    const d = new Date(f.taken_at * 1000);
    const y = utc ? d.getUTCFullYear() : d.getFullYear();
    const m = (utc ? d.getUTCMonth() : d.getMonth()) + 1;
    const key = `${y}-${String(m).padStart(2, "0")}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.files.push(f);
      last.count++;
      continue;
    }
    const label = formatDateWith(f.taken_at, { month: "long", year: "numeric", ...(utc ? { timeZone: "UTC" } : {}) });
    groups.push({ key, label, count: 1, files: [f] });
  }
  return groups;
}

/** The Archived label on a search tile. */
export function ArchivedBadge({ fileId }: { fileId: string }) {
  const t = useT();
  return (
    <View testID={`archived-badge-${fileId}`} pointerEvents="none" className="absolute start-1.5 top-1.5 flex-row items-center gap-1 rounded-full bg-black/55 px-2 py-0.5">
      <Icon name="archive-outline" size={11} color="#ffffff" />
      <Text className="text-[10px] text-white" style={{ fontFamily: fonts.bold }}>{t("album.label.archived")}</Text>
    </View>
  );
}

/** One hit in the 3-up grid: the Library tile, open-only, with the Archived badge when the server says so. */
export function SearchTile({ file, row, col, onOpen }: { file: SearchItem; row: number; col: number; onOpen: () => void }) {
  const p = { file, selectable: false, selected: false, checks: false, row, col, onOpen, onToggle: noop };
  return (
    <View style={TILE_CELL}>
      {isVideo(file) ? <VideoTile key={file.id} {...p} square /> : <PhotoTile {...p} />}
      {file.archived === true ? <ArchivedBadge fileId={file.id} /> : null}
    </View>
  );
}

/** A grid cell's recycling type, so photo and video tiles keep their own pools. */
export function searchCellType(cell: LibraryCell): string {
  return cell.t === "file" ? (isVideo(cell.file) ? "video" : "photo") : cell.t;
}

/**
 * What to say about the AI content part: "still reading" while photos wait to
 * be read; the Settings link only for someone who may switch AI search on
 * when it is off; a quiet note when it is busy. Nothing for a plan without
 * it, a failure, or "not asked".
 */
export function ContentNote({ content }: { content: SearchContent }) {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const reading = content.indexing_pending > 0;
  const enable = content.reason === "off" && content.can_enable;
  const busy = content.reason === "busy";
  if (!reading && !enable && !busy) return null;
  return (
    <View className="gap-1.5 px-3 pb-1 pt-3">
      {reading ? (
        <Text testID="search-still-reading" className="text-[13px] leading-5 text-muted-foreground">
          {t("album.search.stillReading", { count: content.indexing_pending })}
        </Text>
      ) : null}
      {enable ? (
        <Pressable
          testID="search-enable-content"
          accessibilityRole="link"
          onPress={() => router.push("/workspace-settings")}
          hitSlop={8}
          className="min-h-[44px] flex-row items-center gap-1.5 self-start"
        >
          <Icon name="scan-outline" size={16} color={tokens.primaryText} />
          <Text className="text-[14px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("album.search.enableContent")}</Text>
        </Pressable>
      ) : null}
      {busy ? (
        <Text testID="search-content-busy" className="text-[13px] leading-5 text-muted-foreground">{t("album.search.busy")}</Text>
      ) : null}
    </View>
  );
}
