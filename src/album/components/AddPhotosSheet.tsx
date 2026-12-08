import { useEffect } from "react";
import { Modal, Pressable, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { useAlbumMutations } from "../hooks";
import { TimelineGrid, useSelection } from "./TimelineGrid";

const PHOTOS_SCOPE = { archived: "exclude" } as const;

/**
 * "Add photos" in an album: the Photos timeline in pick mode. The photos are
 * added as pointers - they stay in their folders and show up in the album.
 */
export function AddPhotosSheet({ visible, wsId, albumId, albumTitle, onClose }: {
  visible: boolean;
  wsId: string | null;
  albumId: string;
  albumTitle: string;
  onClose: () => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const sel = useSelection();
  const m = useAlbumMutations(wsId);
  const { start, stop } = sel;

  useEffect(() => {
    if (visible) start();
    else stop();
  }, [visible, start, stop]);

  const add = () => {
    if (sel.ids.length === 0 || m.add.isPending) return;
    m.add.mutate(
      { albumId, fileIds: sel.ids },
      {
        onSuccess: () => {
          toast(t("album.status.addedToTitle", { title: albumTitle }));
          onClose();
        },
        onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
      },
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaProvider>
        <SafeAreaView className="flex-1 bg-background" edges={["top", "bottom"]} testID="add-photos-sheet">
          <View className="min-h-[52px] flex-row items-center justify-between border-b border-border px-4">
            <Pressable testID="add-photos-cancel" accessibilityRole="button" onPress={onClose} hitSlop={10} className="min-w-[64px] py-2">
              <Text className="text-[15px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.cancel")}</Text>
            </Pressable>
            <Text className="min-w-0 flex-1 text-center text-base text-foreground" style={{ fontFamily: fonts.bold }} numberOfLines={1} accessibilityRole="header">
              {t("album.action.addPhotos")}
            </Text>
            <Pressable
              testID="add-photos-confirm"
              accessibilityRole="button"
              accessibilityState={{ disabled: sel.ids.length === 0, busy: m.add.isPending }}
              disabled={sel.ids.length === 0 || m.add.isPending}
              onPress={add}
              hitSlop={10}
              className={"min-w-[64px] items-end py-2 " + (sel.ids.length === 0 ? "opacity-40" : "")}
            >
              <Text className="text-[15px]" style={{ color: tokens.primaryText, fontFamily: fonts.bold }}>
                {sel.ids.length > 0 ? t("album.action.addCount", { count: sel.ids.length }) : t("album.action.add")}
              </Text>
            </Pressable>
          </View>
          <TimelineGrid wsId={wsId} scope={PHOTOS_SCOPE} kind="media" selecting selected={sel.selected} onToggle={sel.toggle} />
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
