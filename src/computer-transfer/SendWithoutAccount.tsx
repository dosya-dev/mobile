import { Pressable } from "react-native";
import { useRouter } from "expo-router";
import { useT } from "@/lib/i18n";
import { fonts } from "@/theme/fonts";
import { Text } from "@/ui/Text";
import { computerTransferNative } from "../../modules/dosya-computer-transfer";

/** For who came for this one thing: it needs no account, and says so. */
export function SendWithoutAccount() {
  const t = useT();
  const router = useRouter();
  if (!computerTransferNative) return null;
  return (
    <Pressable testID="send-without-account" accessibilityRole="link" onPress={() => router.push("/send-to-computer")} className="mt-2 items-center p-2" hitSlop={4}>
      <Text className="text-center text-sm text-foreground underline" style={{ fontFamily: fonts.medium }}>{t("computer-transfer.action.sendWithoutAccount")}</Text>
    </Pressable>
  );
}
