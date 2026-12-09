import { useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Text } from "@/ui/Text";
import { Icon } from "@/ui/Icon";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { inputStartAlign } from "@/lib/direction";
import { CAPTION_MAX } from "./format.generated";

/**
 * A Story day's caption, edited in place: tap to edit, the keyboard's Done
 * or Save saves, Cancel puts the old words back. Leaving the field does not
 * save on its own: a tap on Cancel blurs the field first, and must not write. 280 characters
 * at most, the same as the server Story. Read-only members see the words only.
 */
export function DayCaption({ day, text, canWrite, onSave }: { day: string; text: string; canWrite: boolean; onSave(text: string): void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const done = useRef(false);

  const save = () => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    const next = draft.trim().slice(0, CAPTION_MAX);
    if (next !== text) onSave(next);
  };
  const cancel = () => {
    done.current = true;
    setDraft(text);
    setEditing(false);
  };

  if (editing) {
    return (
      <View className="mt-1.5 gap-1.5">
        <TextInput
          testID={`vault-caption-input-${day}`}
          value={draft}
          onChangeText={(v) => setDraft(v.slice(0, CAPTION_MAX))}
          maxLength={CAPTION_MAX}
          multiline
          autoFocus
          submitBehavior="blurAndSubmit"
          returnKeyType="done"
          onSubmitEditing={save}
          accessibilityLabel={t("vault.album.addCaption")}
          placeholder={t("vault.album.addCaption")}
          placeholderTextColor={tokens.mutedForeground}
          className="rounded-xl border px-3 py-2 text-[14px] text-foreground"
          style={[{ borderColor: tokens.inputBorder, fontFamily: fonts.regular }, inputStartAlign()]}
        />
        <View className="flex-row justify-between">
          <Pressable testID={`vault-caption-cancel-${day}`} accessibilityRole="button" onPress={cancel} hitSlop={8}>
            <Text className="text-[13px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("common.cancel")}</Text>
          </Pressable>
          <Text className="text-[12px] text-muted-foreground">{draft.length}/{CAPTION_MAX}</Text>
          <Pressable testID={`vault-caption-save-${day}`} accessibilityRole="button" onPress={save} hitSlop={8}>
            <Text className="text-[13px]" style={{ color: tokens.primaryText, fontFamily: fonts.bold }}>{t("common.save")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }
  if (text) {
    return canWrite ? (
      <Pressable testID={`vault-caption-${day}`} accessibilityRole="button" onPress={() => { done.current = false; setDraft(text); setEditing(true); }}>
        <Text className="mt-1 text-[14px] leading-5 text-foreground">{text}</Text>
      </Pressable>
    ) : (
      <Text testID={`vault-caption-${day}`} className="mt-1 text-[14px] leading-5 text-foreground">{text}</Text>
    );
  }
  if (!canWrite) return null;
  return (
    <Pressable testID={`vault-caption-add-${day}`} accessibilityRole="button" onPress={() => { done.current = false; setDraft(""); setEditing(true); }} className="mt-1 flex-row items-center gap-1.5" hitSlop={6}>
      <Icon name="pencil-outline" size={14} color={tokens.mutedForeground} />
      <Text className="text-[13px] text-muted-foreground">{t("vault.album.addCaption")}</Text>
    </Pressable>
  );
}
