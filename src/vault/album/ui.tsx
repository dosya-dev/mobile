import { useCallback, useMemo, type ReactElement, type ReactNode } from "react";
import { FlatList, useWindowDimensions, View } from "react-native";
import { useFocusEffect, type Router } from "expo-router";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { formatDateWith } from "@/lib/format-locale";
import type { useT } from "@/lib/i18n";

type T = ReturnType<typeof useT>;
import { useVault } from "../store";
import { useSpaceHere } from "../ui/useSpaceHere";
import { AlbumLimitError, type PhotoIndexEntry, type VaultAlbum } from "./format.generated";
import { vaultAlbumContext } from "./hooks";
import { VaultThumb } from "./VaultThumb";
import { AlbumEmpty } from "@/album/components/TimelineGrid";

/**
 * Open the Space a deep link or a back-and-forth points at, once the Vault is
 * unlocked. False when it is one of another storage workspace: the screen
 * draws nothing then, and is on its way back to the front one (useSpaceHere).
 */
export function useVaultSpaceOpen(spaceId: string): boolean {
  const status = useVault((s) => s.status);
  const here = useSpaceHere(spaceId);
  useFocusEffect(
    useCallback(() => {
      if (status !== "unlocked" || !here) return;
      if (useVault.getState().activeSpaceId !== spaceId) void useVault.getState().openSpace(spaceId);
    }, [spaceId, status, here]),
  );
  return here;
}

/** The sentence for a failed album write: a full album has its own. */
export function albumErrorMessage(e: unknown, t: T): string {
  return e instanceof AlbumLimitError ? t("vault.album.tooLarge") : t("vault.album.saveError");
}

/** 'YYYY-MM' -> "July 2026" (UTC: the keys are UTC). */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return formatDateWith(new Date(Date.UTC(y!, (m ?? 1) - 1, 1)), { month: "long", year: "numeric", timeZone: "UTC" });
}

/** 'YYYY-MM-DD' -> "12 July 2026". */
export function dayLabel(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return formatDateWith(new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1)), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** A photo's date for its accessibility label (formatDateWith takes unix seconds). */
export function photoDateLabel(e: PhotoIndexEntry): string {
  return formatDateWith(e.taken_at, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Unix seconds range -> "12 – 14 Jul 2026" style, via two dates. */
export function rangeLabel(from: number, to: number): string {
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
  const a = formatDateWith(from, opts);
  const b = formatDateWith(to, opts);
  return a === b ? a : `${a} – ${b}`;
}

/**
 * Open the original through the Vault file screen. The index carries no file
 * name, so the folder is listed once (decrypted here, never sent anywhere) to
 * find it; the screen needs the name to pick the image stage.
 */
export async function openVaultPhoto(router: Router, spaceId: string, e: PhotoIndexEntry): Promise<void> {
  let name = "photo.jpg";
  try {
    const found = (await vaultAlbumContext(spaceId)?.ops.list(e.folderId))?.find((x) => x.id === e.fileId);
    if (found) name = found.name;
  } catch {
    // The stage still opens the image under a generic name.
  }
  router.push({ pathname: "/vault/file", params: { spaceId, folderId: e.folderId, entryId: e.fileId, name, size: "" } });
}

export function ReadOnlyNote({ t }: { t: T }) {
  const { tokens } = useColorTheme();
  return (
    <View testID="vault-album-readonly" className="mx-4 my-2 flex-row items-center gap-2 rounded-xl bg-muted px-3 py-2.5">
      <Icon name="lock-closed-outline" size={16} color={tokens.mutedForeground} />
      <Text className="flex-1 text-[13px] leading-[18px] text-muted-foreground">{t("vault.album.readOnly")}</Text>
    </View>
  );
}

export interface PhotoGroup {
  key: string;
  label: string;
  /** Drawn under the label (Story: the day's caption). */
  extra?: ReactNode;
  entries: PhotoIndexEntry[];
}

type Row = { kind: "head"; key: string; group: PhotoGroup } | { kind: "row"; key: string; entries: PhotoIndexEntry[] };

const COLUMNS = 3;

/** Month or day groups of square tiles, three to a row, in one recycling list. */
export function PhotoSections({ spaceId, groups, onPress, onLongPress, selected, header, empty, testID, labelFor }: {
  spaceId: string;
  groups: PhotoGroup[];
  onPress(e: PhotoIndexEntry): void;
  onLongPress?(e: PhotoIndexEntry): void;
  /** Set while selecting. */
  selected?: ReadonlySet<string>;
  header?: ReactElement | null;
  empty?: ReactElement | null;
  testID?: string;
  labelFor(e: PhotoIndexEntry): string;
}) {
  const { width } = useWindowDimensions();
  const size = Math.floor(width / COLUMNS);
  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const g of groups) {
      out.push({ kind: "head", key: `h:${g.key}`, group: g });
      for (let i = 0; i < g.entries.length; i += COLUMNS) out.push({ kind: "row", key: `r:${g.key}:${i}`, entries: g.entries.slice(i, i + COLUMNS) });
    }
    return out;
  }, [groups]);
  return (
    <FlatList
      testID={testID}
      data={rows}
      keyExtractor={(r) => r.key}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
      renderItem={({ item }) =>
        item.kind === "head" ? (
          <View className="px-4 pb-2 pt-4">
            <Text accessibilityRole="header" className="text-[15px] text-foreground" style={{ fontFamily: fonts.bold }}>{item.group.label}</Text>
            {item.group.extra}
          </View>
        ) : (
          <View className="flex-row">
            {item.entries.map((e) => (
              <VaultThumb
                key={e.fileId}
                spaceId={spaceId}
                entry={e}
                size={size}
                label={labelFor(e)}
                selected={selected ? selected.has(e.fileId) : undefined}
                onPress={() => onPress(e)}
                onLongPress={onLongPress ? () => onLongPress(e) : undefined}
              />
            ))}
          </View>
        )
      }
    />
  );
}

/** The album's cover tile: its cover when it is still in the Space, else its first photo that is. */
export function coverOf(album: VaultAlbum, byId: Map<string, PhotoIndexEntry>): PhotoIndexEntry | undefined {
  if (album.cover && byId.has(album.cover)) return byId.get(album.cover);
  for (const id of album.items) {
    const e = byId.get(id);
    if (e) return e;
  }
  return undefined;
}


/** What Photos, Albums and an album show when Album in Vault is off for the Space: no query runs. */
export function VaultAlbumUnavailable({ t }: { t: ReturnType<typeof useT> }) {
  return <AlbumEmpty testID="vault-album-unavailable" icon="images-outline" title={t("album.empty.albumIsNotAvailableInThisWorkspace")} />;
}
