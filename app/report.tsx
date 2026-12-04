import { useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Text } from "@/ui/Text";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { toast } from "@/ui/toast";
import { useT } from "@/lib/i18n";
import { richText } from "@/lib/rich-text";
import { useColorTheme } from "@/theme/useColorTheme";
import { fonts } from "@/theme/fonts";
import { inputStartAlign } from "@/lib/direction";
import {
  REPORT_DETAILS_MAX, REPORT_REASONS, REPORT_REASON_LABEL, submitReport,
  type ReportReason, type ReportTargetType,
} from "@/moderation/api";

const TARGET_TYPES: readonly ReportTargetType[] = ["file", "folder", "comment", "share"];

/**
 * Report something another person put in front of you: a file or folder in a
 * workspace, a comment, or a link shared with you. One reason, optional
 * details, Submit. Opened by openReport() from the menus that offer "Report".
 */
export default function ReportScreen() {
  const t = useT();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const params = useLocalSearchParams<{ type?: string; id?: string; workspaceId?: string; userId?: string; name?: string }>();
  const type = TARGET_TYPES.find((x) => x === params.type) ?? null;
  const id = params.id ?? "";
  const name = params.name ?? "";

  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [sending, setSending] = useState(false);

  const canSend = !!type && !!id && !!reason && !sending;

  const send = async () => {
    if (!canSend || !type || !reason) return;
    setSending(true);
    try {
      await submitReport({
        target_type: type,
        target_id: id,
        workspace_id: params.workspaceId || undefined,
        reported_user_id: params.userId || undefined,
        target_name: name || undefined,
        reason,
        details: details.trim() || undefined,
      });
      toast(t("moderation.success.thanksForReporting"));
      router.back();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrongTryAgain"), "error");
      setSending(false);
    }
  };

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ title: t("moderation.action.report"), headerShown: true }} />
      <ScrollView contentContainerClassName="px-5 py-4 gap-4" keyboardShouldPersistTaps="handled">
        {name ? (
          <Text className="text-sm text-muted-foreground" testID="report-target">
            {richText(t("moderation.description.youAreReportingName"), {
              name: <Text style={{ fontFamily: fonts.medium }} className="text-foreground">{name}</Text>,
            })}
          </Text>
        ) : null}

        <Text className="text-base text-foreground" style={{ fontFamily: fonts.medium }} accessibilityRole="header">
          {t("moderation.heading.whyAreYouReportingThis")}
        </Text>

        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={t("moderation.heading.whyAreYouReportingThis")}
          className="overflow-hidden rounded-xl border border-border bg-card"
        >
          {REPORT_REASONS.map((r, i) => {
            const selected = reason === r;
            const label = t(REPORT_REASON_LABEL[r]);
            return (
              <Pressable
                key={r}
                testID={`report-reason-${r}`}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ checked: selected, disabled: sending }}
                disabled={sending}
                onPress={() => setReason(r)}
                className={"flex-row items-center gap-3 px-4 py-3" + (i < REPORT_REASONS.length - 1 ? " border-b border-border" : "")}
              >
                <Text className="flex-1 text-base text-foreground">{label}</Text>
                <Icon
                  name={selected ? "checkmark-circle" : "ellipse-outline"}
                  size={20}
                  color={selected ? tokens.primary : tokens.mutedForeground}
                />
              </Pressable>
            );
          })}
        </View>

        <View>
          <Text className="mb-1 text-sm text-foreground" style={{ fontFamily: fonts.medium }}>
            {t("moderation.label.detailsOptional")}
          </Text>
          <TextInput
            testID="report-details"
            value={details}
            onChangeText={setDetails}
            placeholder={t("moderation.placeholder.anythingThatHelpsUsReviewIt")}
            placeholderTextColor={tokens.mutedForeground}
            multiline
            maxLength={REPORT_DETAILS_MAX}
            editable={!sending}
            accessibilityLabel={t("moderation.label.detailsOptional")}
            className="min-h-28 rounded-xl border border-border bg-card px-3 py-2 text-base text-foreground"
            style={{ fontFamily: fonts.regular, textAlignVertical: "top", ...inputStartAlign() }}
          />
        </View>

        <View className="gap-2">
          <Button testID="report-submit" title={t("moderation.action.submitReport")} onPress={() => void send()} loading={sending} disabled={!canSend} />
          <Button testID="report-cancel" title={t("common.cancel")} variant="ghost" disabled={sending} onPress={() => router.back()} />
        </View>
      </ScrollView>
    </View>
  );
}
