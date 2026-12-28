import { View } from "react-native";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import type { ExtensionProgress } from "@/backup/ledger";
import { systemUploadsLine } from "./systemUploads";

/** The dashboard row for the uploads iOS makes on its own: what they are, when
 * they tend to happen, and how many there were. Nothing here can be tapped. */
export function SystemUploadsCard({ progress }: { progress: ExtensionProgress | null }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const line = systemUploadsLine(progress);
  return (
    <View
      testID="system-uploads"
      accessible
      className="mt-3 flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3 py-2.5"
    >
      <Icon name="cloud-upload-outline" size={18} color={tokens.primary} />
      <View className="flex-1">
        <Text className="text-xs font-semibold text-foreground">{t("backup.heading.iosUploadsInTheBackground")}</Text>
        <Text className="mt-0.5 text-xs leading-4 text-muted-foreground">
          {t("backup.description.iosSchedulesTheseUploadsItselfMostHappenWhileChargingOnWiFi")}
        </Text>
        {line ? (
          <Text testID="system-uploads-count" className="mt-0.5 text-xs leading-4 text-foreground">{line}</Text>
        ) : null}
      </View>
    </View>
  );
}
