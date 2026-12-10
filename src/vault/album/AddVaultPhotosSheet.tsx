import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { monthKey, type PhotoIndexEntry } from "./format.generated";
import { PhotoSections, monthLabel, photoDateLabel, type PhotoGroup } from "./ui";

/**
 * "Add photos" for a Vault album: the Space's photo index as a month grid in
 * pick mode, without the photos already in the album. A failed index read
 * (`error`) shows the failed-load state with Try again (`onRetry`), never
 * "no photos".
 */
export function AddVaultPhotosSheet({ visible, spaceId, entries, exclude, busy, error, onRetry, onClose, onAdd }: {
  visible: boolean;
  spaceId: string;
  entries: PhotoIndexEntry[];
  exclude: ReadonlySet<string>;
  busy: boolean;
  /** The Space's photo index failed to load. */
  error?: boolean;
  onRetry?(): void;
  onClose(): void;
  onAdd(fileIds: string[]): void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (visible) setPicked(new Set());
  }, [visible]);

  const groups = useMemo<PhotoGroup[]>(() => {
    const list = entries.filter((e) => !exclude.has(e.fileId)).sort((a, b) => b.taken_at - a.taken_at || (a.fileId < b.fileId ? -1 : 1));
    const out: PhotoGroup[] = [];
    for (const e of list) {
      const k = monthKey(e.taken_at);
      const last = out[out.length - 1];
      if (last && last.key === k) last.entries.push(e);
      else out.push({ key: k, label: monthLabel(k), entries: [e] });
    }
    return out;
  }, [entries, exclude]);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Keep the index's order, not the tap order.
  const ids = groups.flatMap((g) => g.entries.map((e) => e.fileId)).filter((id) => picked.has(id));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaProvider>
        <SafeAreaView className="flex-1 bg-background" edges={["top", "bottom"]} testID="vault-add-photos-sheet">
          <View className="min-h-[52px] flex-row items-center justify-between border-b border-border px-4">
            <Pressable testID="vault-add-photos-cancel" accessibilityRole="button" onPress={onClose} hitSlop={10} className="min-w-[64px] py-2">
              <Text className="text-[15px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.cancel")}</Text>
            </Pressable>
            <Text className="min-w-0 flex-1 text-center text-base text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1} accessibilityRole="header">
              {t("vault.album.addPhotos")}
            </Text>
            <Pressable
              testID="vault-add-photos-confirm"
              accessibilityRole="button"
              accessibilityState={{ disabled: ids.length === 0, busy }}
              disabled={ids.length === 0 || busy}
              onPress={() => onAdd(ids)}
              hitSlop={10}
              className={"min-w-[64px] items-end py-2 " + (ids.length === 0 ? "opacity-40" : "")}
            >
              <Text className="text-[15px]" style={{ color: tokens.primaryText, fontFamily: fonts.bold }}>
                {t("album.action.addCount", { count: ids.length })}
              </Text>
            </Pressable>
          </View>
          <PhotoSections
            spaceId={spaceId}
            groups={groups}
            selected={picked}
            labelFor={photoDateLabel}
            onPress={(e) => toggle(e.fileId)}
            empty={
              error && onRetry ? (
                <ErrorState testID="vault-add-photos-error" compact icon="images-outline" cards="photos" title={t("vault.album.loadErrorTitle")} body={t("vault.description.yourFilesAreStillEncryptedAndSafe")} onRetry={onRetry} />
              ) : entries.length > 0 ? (
                // Every photo in the Space is already in this album.
                <AlbumEmpty testID="vault-add-photos-all-in" icon="images-outline" compact title={t("vault.album.allPhotosAlreadyInAlbum")} />
              ) : (
                <AlbumEmpty testID="vault-add-photos-empty" icon="images-outline" compact title={t("vault.album.noPhotos")} description={t("vault.album.noPhotosHint")} />
              )
            }
          />
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
