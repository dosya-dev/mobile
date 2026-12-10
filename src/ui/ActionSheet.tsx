import { Modal, Pressable, ScrollView, View } from "react-native";
import { Text } from "@/ui/Text";
import { Icon, type IconName } from "@/ui/Icon";
import { useColorTheme } from "@/theme/useColorTheme";
import { useSheetBottomPad } from "./sheetInsets";
import { useAfterDismiss } from "./afterDismiss";
import { useT } from "@/lib/i18n";

export interface SheetAction {
  label: string;
  icon?: IconName;
  /** A short value shown at the row's end, such as the current setting ("Gallery"). */
  detail?: string;
  destructive?: boolean;
  onPress: () => void;
}

export function ActionSheet({ visible, onClose, actions }: { visible: boolean; onClose: () => void; actions: SheetAction[] }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const sheetPad = useSheetBottomPad();
  // An item may open a native picker or another modal, which iOS will not
  // present over a sheet that is still sliding away. See afterDismiss.ts.
  const after = useAfterDismiss();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={after.onDismiss}>
      <View className="flex-1 justify-end bg-black/40">
        {/* The backdrop is a sibling behind the panel, not its parent: a
            Pressable is one accessible element, so wrapping the panel in it
            would read the whole sheet as a single "close" button. */}
        <Pressable
          className="absolute inset-0"
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t("common.close")}
          testID="action-sheet-backdrop"
        />
        <View
          className="rounded-t-2xl bg-card p-2"
          style={{ paddingBottom: sheetPad }}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          testID="action-sheet"
        >
          <ScrollView className="max-h-96" showsVerticalScrollIndicator={false}>
            {actions.map((a) => (
              <Pressable
                key={a.label}
                accessibilityRole="button"
                accessibilityLabel={a.detail ? `${a.label}, ${a.detail}` : a.label}
                accessibilityHint={a.destructive ? t("common.accessibility.destructiveAction") : undefined}
                onPress={() => { onClose(); after.queue(a.onPress); }}
                className="flex-row items-center gap-3 px-4 py-4"
              >
                {a.icon ? <Icon name={a.icon} size={22} color={a.destructive ? tokens.destructive : tokens.foreground} /> : null}
                <Text className={"flex-1 text-base " + (a.destructive ? "text-destructive" : "text-foreground")}>{a.label}</Text>
                {a.detail ? <Text className="text-base text-muted-foreground" numberOfLines={1}>{a.detail}</Text> : null}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
