import { useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { Text } from "@/ui/Text";
import { ErrorText } from "@/ui/ErrorText";
import { Button } from "@/ui/Button";
import { toast } from "@/ui/toast";
import { useT, useLocale } from "@/lib/i18n";
import { useColorTheme } from "@/theme/useColorTheme";
import { fonts } from "@/theme/fonts";
import { inputStartAlign } from "@/lib/direction";
import { localDigits } from "@/lib/format-locale";
import { ApiError } from "@/api/errors";
import { sendFeedback, type FeedbackTopic } from "@/feedback/api";

const BODY_MAX = 2000;
const COUNTER_FROM = 1800;
const TOPICS: FeedbackTopic[] = ["idea", "annoying", "love", "other"];

/**
 * Send feedback: an optional topic chip, one free-text box, Send. Pushed from
 * Profile. A refused send (rate limit, feedback paused) keeps the text and says
 * why inline.
 */
export default function FeedbackScreen() {
  const t = useT();
  const { locale } = useLocale();
  const { tokens } = useColorTheme();
  const router = useRouter();
  const [topic, setTopic] = useState<FeedbackTopic | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labels: Record<FeedbackTopic, string> = {
    idea: t("feedback.label.idea"),
    annoying: t("feedback.label.somethingsAnnoying"),
    love: t("feedback.label.loveIt"),
    other: t("feedback.label.other"),
  };

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendFeedback({ topic: topic ?? undefined, body, locale });
      toast(t("feedback.success.thanksWeGotIt"));
      router.back();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 429 ? t("feedback.error.tooManyMessages")
          : status === 503 ? t("feedback.error.feedbackIsPaused")
            : t("feedback.error.couldNotSendFeedback"),
      );
      setSending(false);
    }
  };

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ title: t("feedback.heading.sendFeedback"), headerShown: true }} />
      <ScrollView contentContainerClassName="px-5 py-4 gap-4" keyboardShouldPersistTaps="handled">
        <Text className="text-sm text-muted-foreground">
          {t("feedback.description.tellUsWhatsWorkingWhatIsntOrWhatYouWishDosyaDid")}
        </Text>

        <View accessibilityRole="radiogroup" accessibilityLabel={t("feedback.accessibility.topic")} className="flex-row flex-wrap gap-2">
          {TOPICS.map((id) => {
            const selected = topic === id;
            return (
              <Pressable
                key={id}
                testID={`topic-${id}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected, disabled: sending }}
                disabled={sending}
                onPress={() => setTopic(selected ? null : id)}
                className={"rounded-full border px-3.5 py-1.5 " + (selected ? "border-foreground bg-foreground" : "border-border bg-card")}
              >
                <Text className={"text-sm " + (selected ? "text-background" : "text-foreground")}>{labels[id]}</Text>
              </Pressable>
            );
          })}
        </View>

        <View>
          <TextInput
            testID="feedback-text"
            value={text}
            onChangeText={setText}
            placeholder={t("feedback.placeholder.whatIsOnYourMind")}
            placeholderTextColor={tokens.mutedForeground}
            multiline
            maxLength={BODY_MAX}
            editable={!sending}
            accessibilityLabel={t("feedback.accessibility.yourFeedback")}
            className="min-h-32 rounded-xl border border-border bg-card px-3 py-2 text-base text-foreground"
            style={{ fontFamily: fonts.regular, textAlignVertical: "top", ...inputStartAlign() }}
          />
          <View className="mt-1.5 flex-row items-start justify-between gap-3">
            <Text className="flex-1 text-xs text-muted-foreground">{t("feedback.description.pleaseDontIncludePersonalDetails")}</Text>
            {text.length >= COUNTER_FROM ? (
              <Text testID="feedback-counter" className="text-xs text-muted-foreground">
                {t("feedback.label.charactersCount", { count: localDigits(text.length), max: localDigits(BODY_MAX) })}
              </Text>
            ) : null}
          </View>
        </View>

        {error ? <ErrorText className="text-sm text-destructive">{error}</ErrorText> : null}

        <View className="gap-2">
          <Button testID="feedback-send" title={t("feedback.action.send")} onPress={send} loading={sending} disabled={!text.trim()} />
          <Button testID="feedback-cancel" title={t("common.cancel")} variant="ghost" disabled={sending} onPress={() => router.back()} />
        </View>
      </ScrollView>
    </View>
  );
}
