import { useEffect, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorText";
import { SheetHandle } from "@/ui/SheetHandle";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { useT } from "@/lib/i18n";
import { useAlbumMutations } from "../hooks";
import { layoutOf, type AlbumLayout } from "../layout";
import { KindCards } from "./KindCards";

/**
 * Change kind: the same four kinds as rows. Save sends the layout alone; the
 * album's photos, members and folder are untouched. A failed save keeps the
 * sheet open with the error.
 */
export function ChangeKindSheet({ visible, wsId, album, onClose }: {
  visible: boolean;
  wsId: string;
  album: { id: string; layout?: string | null };
  onClose: () => void;
}) {
  const t = useT();
  const pad = useSheetBottomPad();
  const m = useAlbumMutations(wsId);
  const current = layoutOf(album);
  const [kind, setKind] = useState<AlbumLayout>(current);
  const [error, setError] = useState<string | null>(null);
  const { reset } = m.setLayout;

  // Start from the album's kind each time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setKind(current);
    setError(null);
    reset();
  }, [visible, current, reset]);

  const save = () => {
    if (kind === current) {
      onClose();
      return;
    }
    setError(null);
    m.setLayout.mutate(
      { albumId: album.id, layout: kind },
      {
        onSuccess: onClose,
        onError: (e) => setError(e instanceof Error && e.message ? e.message : t("common.error.somethingWentWrong")),
      },
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/40">
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityRole="button" accessibilityLabel={t("common.close")} testID="change-kind-backdrop" />
        <View testID="change-kind-sheet" className="rounded-t-[22px] bg-card" style={{ paddingBottom: pad }} accessibilityViewIsModal onAccessibilityEscape={onClose}>
          <SheetHandle onDismiss={onClose} className="px-4 pt-2.5">
            <Text className="pt-1 text-xl text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{t("album.label.changeHowAlbumLooks")}</Text>
            <Text className="pb-3 pt-1 text-[13.5px] leading-[19px] text-muted-foreground">{t("album.description.pickHowItLooks")}</Text>
          </SheetHandle>
          <View className="px-4">
            <KindCards value={kind} onChange={(k) => { setKind(k); setError(null); }} variant="rows" />
            {error ? <ErrorText testID="change-kind-error" className="pt-3 text-sm text-destructive">{error}</ErrorText> : null}
          </View>
          <View className="px-4 pt-3">
            <Button testID="change-kind-save" title={t("common.save")} onPress={save} loading={m.setLayout.isPending} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
