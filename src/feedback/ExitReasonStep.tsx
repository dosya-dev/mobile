import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Text } from "@/ui/Text";
import { Button } from "@/ui/Button";
import { useT } from "@/lib/i18n";
import { useColorTheme } from "@/theme/useColorTheme";
import { fonts } from "@/theme/fonts";
import { inputStartAlign } from "@/lib/direction";
import type { ExitReason } from "./api";

const DETAIL_MAX = 2000;
const REASONS: ExitReason[] = ["too_expensive", "too_slow", "missing_feature", "switching", "not_using", "other"];

export interface ExitReasonAnswer { reason: ExitReason; detail?: string }

/**
 * Optional "what's the main reason?" step shown before the account is deleted.
 * `onContinue(null)` means Skip. This only collects the answer: the caller sends
 * it after the delete has succeeded. While `busy` (the caller is already
 * working) both buttons and the options are disabled.
 */
export function ExitReasonStep({ onContinue, busy = false }: {
  onContinue: (answer: ExitReasonAnswer | null) => void;
  busy?: boolean;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const [reason, setReason] = useState<ExitReason | null>(null);
  const [detail, setDetail] = useState("");

  const labels: Record<ExitReason, string> = {
    too_expensive: t("feedback.label.tooExpensive"),
    too_slow: t("feedback.label.tooSlow"),
    missing_feature: t("feedback.label.missingAFeatureINeed"),
    switching: t("feedback.label.movingToAnotherService"),
    not_using: t("feedback.label.iDontUseItEnough"),
    other: t("feedback.label.other"),
  };

  // Picking Other asks what it was, so an Other with no words is less likely. Still optional.
  const detailLabel = reason === "other" ? t("feedback.label.whatWasItOptional") : t("feedback.label.anythingElseOptional");

  const submit = () => {
    if (!reason || busy) return;
    const text = detail.trim();
    onContinue(text ? { reason, detail: text } : { reason });
  };

  return (
    <View testID="exit-reason-state">
      <Text className="text-lg text-foreground" style={{ fontFamily: fonts.bold }}>
        {t("feedback.heading.beforeYouGoWhatsTheMainReason")}
      </Text>
      <Text className="mt-1 text-sm text-muted-foreground">{t("feedback.description.optionalItHelpsUsFixTheRightThing")}</Text>

      <View accessibilityRole="radiogroup" className="mt-4 gap-2">
        {REASONS.map((id) => {
          const selected = reason === id;
          return (
            <Pressable
              key={id}
              testID={`exit-reason-${id}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled: busy }}
              disabled={busy}
              onPress={() => setReason(id)}
              className={"flex-row items-center gap-3 rounded-lg border px-3 py-3 " + (selected ? "border-foreground bg-secondary" : "border-border bg-card")}
            >
              <View
                className={"h-4 w-4 rounded-full border " + (selected ? "border-[5px] border-foreground" : "border-muted-foreground")}
              />
              <Text className="flex-1 text-sm text-foreground">{labels[id]}</Text>
            </Pressable>
          );
        })}
      </View>

      <Text className="mt-4 text-xs text-foreground" style={{ fontFamily: fonts.medium }}>
        {detailLabel}
      </Text>
      <TextInput
        value={detail}
        onChangeText={setDetail}
        multiline
        maxLength={DETAIL_MAX}
        editable={!busy}
        accessibilityLabel={detailLabel}
        placeholderTextColor={tokens.mutedForeground}
        className="mt-1.5 min-h-16 rounded-xl border border-border bg-card px-3 py-2 text-base text-foreground"
        style={{ fontFamily: fonts.regular, textAlignVertical: "top", ...inputStartAlign() }}
      />
      <Text className="mt-1.5 text-xs text-muted-foreground">{t("feedback.description.pleaseDontIncludePersonalDetails")}</Text>

      <View className="mt-5 gap-2">
        <Button
          testID="exit-reason-continue"
          title={t("feedback.action.continue")}
          onPress={submit}
          disabled={!reason || busy}
        />
        <Button
          testID="exit-reason-skip"
          title={t("feedback.action.skip")}
          variant="ghost"
          onPress={() => { if (!busy) onContinue(null); }}
          disabled={busy}
        />
      </View>
    </View>
  );
}
