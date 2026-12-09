import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, View } from "react-native";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorText";
import { SheetHandle } from "@/ui/SheetHandle";
import { Text } from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import { fonts } from "@/theme/fonts";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { useT } from "@/lib/i18n";
import { TITLE_MAX, type VaultAlbum, type VaultAlbumLayout } from "./format.generated";
import { useVaultAlbumMutations } from "./hooks";
import { LayoutPicker } from "./LayoutPicker";
import { albumErrorMessage } from "./ui";

/** "New album" in a Vault Space: a title, Gallery or Story, and who will see it. */
export function NewVaultAlbumSheet({ visible, spaceId, onClose, onCreated }: {
  visible: boolean;
  spaceId: string;
  onClose(): void;
  onCreated(album: VaultAlbum): void;
}) {
  const t = useT();
  const pad = useSheetBottomPad();
  const { create } = useVaultAlbumMutations(spaceId);
  const [title, setTitle] = useState("");
  const [layout, setLayout] = useState<VaultAlbumLayout>("gallery");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setTitle("");
    setLayout("gallery");
    setError(null);
  }, [visible]);

  const trimmed = title.trim();
  const submit = () => {
    if (trimmed.length === 0 || create.isPending) return;
    setError(null);
    create.mutate(
      { title: trimmed, layout },
      { onSuccess: (album) => onCreated(album), onError: (e) => setError(albumErrorMessage(e, t)) },
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1 justify-end bg-black/40">
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityRole="button" accessibilityLabel={t("common.close")} />
        <View testID="vault-new-album-sheet" className="rounded-t-[22px] bg-card" style={{ paddingBottom: pad }} accessibilityViewIsModal onAccessibilityEscape={onClose}>
          <SheetHandle onDismiss={onClose} className="px-4 pt-2.5">
            <Text className="pb-3 pt-1 text-xl text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{t("vault.album.newAlbum")}</Text>
          </SheetHandle>
          <View className="gap-4 px-4">
            <TextField
              testID="vault-new-album-title"
              label={t("vault.album.titleLabel")}
              value={title}
              onChangeText={setTitle}
              maxLength={TITLE_MAX}
              returnKeyType="done"
              onSubmitEditing={submit}
            />
            <LayoutPicker value={layout} onChange={setLayout} />
            <Text className="text-[13px] leading-[18px] text-muted-foreground">{t("vault.album.everyoneSees")}</Text>
            {error ? <ErrorText testID="vault-new-album-error" className="text-sm text-destructive">{error}</ErrorText> : null}
            <Button testID="vault-new-album-create" title={t("common.action.create")} onPress={submit} loading={create.isPending} disabled={trimmed.length === 0} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
