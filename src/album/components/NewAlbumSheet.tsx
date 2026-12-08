import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { Button } from "@/ui/Button";
import { SheetHandle } from "@/ui/SheetHandle";
import { Text } from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { useKeyboardLift } from "@/ui/useKeyboardLift";
import { useT } from "@/lib/i18n";
import type { AlbumRow } from "../api";
import { useAlbumMutations } from "../hooks";
import type { AlbumLayout } from "../layout";
import { KindCards, useKindMore } from "./KindCards";

/**
 * New album: pick a kind (Gallery by default), read what it does, name it,
 * "Create <kind>". Mirrors the web dialog; the screen opens the new album.
 */
export function NewAlbumSheet({ visible, wsId, onClose, onCreated }: {
  visible: boolean;
  wsId: string;
  onClose: () => void;
  onCreated: (album: AlbumRow) => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const pad = useSheetBottomPad();
  const lift = useKeyboardLift();
  const more = useKindMore();
  const m = useAlbumMutations(wsId);
  const [kind, setKind] = useState<AlbumLayout>("gallery");
  const [name, setName] = useState("");

  useEffect(() => {
    if (!visible) return;
    setKind("gallery");
    setName("");
  }, [visible]);

  const cta = {
    gallery: t("album.action.createGallery"),
    trip: t("album.action.createTrip"),
    story: t("album.action.createStory"),
    board: t("album.action.createBoard"),
  }[kind];
  const placeholder = {
    gallery: t("album.placeholder.nameGallery"),
    trip: t("album.placeholder.nameTrip"),
    story: t("album.placeholder.nameStory"),
    board: t("album.placeholder.nameBoard"),
  }[kind];
  const title = name.trim();

  const create = () => {
    if (!title) return;
    m.create.mutate(
      { title, layout: kind },
      {
        onSuccess: (album) => {
          onClose();
          onCreated(album);
        },
        onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
      },
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/40" style={{ paddingBottom: lift }}>
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityRole="button" accessibilityLabel={t("common.close")} testID="new-album-backdrop" />
        <View testID="new-album-sheet" className="max-h-[92%] rounded-t-[22px] bg-card" style={{ paddingBottom: pad }} accessibilityViewIsModal onAccessibilityEscape={onClose}>
          <SheetHandle onDismiss={onClose} className="px-4 pt-2.5">
            <Text className="pt-1 text-xl text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{t("album.label.newAlbum")}</Text>
            <Text className="pb-3 pt-1 text-[13.5px] leading-[19px] text-muted-foreground">{t("album.description.pickHowItLooks")}</Text>
          </SheetHandle>
          <ScrollView className="px-4" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <KindCards value={kind} onChange={setKind} variant="cards" />
            <View className="my-3.5 rounded-xl bg-muted px-3 py-2.5">
              <Text testID="new-album-more" className="text-[13px] leading-[19px]" style={{ color: tokens.cardForeground }}>{more(kind)}</Text>
            </View>
            <TextField testID="new-album-name" label={t("common.label.name")} value={name} onChangeText={setName} placeholder={placeholder} autoCapitalize="sentences" />
          </ScrollView>
          <View className="px-4 pt-3">
            <Button testID="new-album-create" title={cta} onPress={create} loading={m.create.isPending} disabled={!title} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
