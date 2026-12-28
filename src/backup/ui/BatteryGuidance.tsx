import { useEffect, useState } from "react";
import { AppState, Platform, Pressable, View } from "react-native";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { backgroundBlocks } from "../../../modules/dosya-personas-background";
import { isSamsung, openBatterySettings } from "./batterySettings";

/**
 * The Android setup card about background limits. Shown only from a reading
 * that says battery optimisation is on (or on a Samsung, whose sleeping-apps
 * list no API reports), and never in the way: setup goes on without it.
 */
export function BatteryGuidance() {
  const t = useT();
  const { tokens } = useColorTheme();
  const [optimised, setOptimised] = useState(false);
  const android = Platform.OS === "android";

  useEffect(() => {
    if (!android) return;
    let alive = true;
    const read = () => {
      void backgroundBlocks()
        .then((b) => { if (alive) setOptimised(b.includes("batteryOptimized")); })
        .catch(() => {});
    };
    read();
    // The user comes back from the settings page: read what they chose.
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") read(); });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [android]);

  const samsung = android && isSamsung();
  if (!android || (!optimised && !samsung)) return null;

  return (
    <View testID="battery-guidance" className="mt-5 rounded-2xl border border-border bg-card p-4">
      <View className="flex-row items-center gap-3">
        <Icon name="settings-outline" size={19} color={tokens.foreground} />
        <Text className="flex-1 text-base text-foreground" style={{ fontFamily: fonts.medium }}>
          {optimised ? t("backup.heading.allowBackgroundActivity") : t("backup.heading.samsungMayPauseDosya")}
        </Text>
      </View>
      {optimised ? (
        <Text className="mt-1 text-xs leading-5 text-muted-foreground" style={{ fontFamily: fonts.regular }}>
          {t("backup.description.androidLimitsHowOftenWeCanRunInTheBackgroundAllowBackgroundActivity")}
        </Text>
      ) : null}
      {samsung ? (
        <Text testID="battery-guidance-samsung" className="mt-1 text-xs leading-5 text-muted-foreground" style={{ fontFamily: fonts.regular }}>
          {t("backup.description.samsungMayPauseDosyaAfterThreeDaysUnusedAddDosyaToNeverSleeping")}
        </Text>
      ) : null}
      <Pressable
        testID="battery-guidance-open"
        accessibilityRole="button"
        onPress={() => { void openBatterySettings().catch(() => {}); }}
        hitSlop={8}
        className="mt-3 self-start"
      >
        <Text className="text-sm text-primary" style={{ fontFamily: fonts.medium }}>{t("backup.action.openBatterySettings")}</Text>
      </Pressable>
    </View>
  );
}
