import { useState } from "react";
import { Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { Text } from "@/ui/Text";
import { Button } from "@/ui/Button";
import { Icon } from "@/ui/Icon";
import { useT } from "@/lib/i18n";
import { useColorTheme } from "@/theme/useColorTheme";
import { fonts } from "@/theme/fonts";
import { inputStartAlign } from "@/lib/direction";
import { localDigits } from "@/lib/format-locale";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { useKeyboardLift } from "@/ui/useKeyboardLift";
import type { ClientQuestion, ClientSurvey, SurveyAnswer } from "./api";
import { useSurvey } from "./useSurvey";
import { IconButton } from "@/ui/IconButton";

const TEXT_MAX = 2000;
const SCORES = Array.from({ length: 11 }, (_, i) => i);

type Draft = { score?: number; choice?: string; other?: string; text?: string };

function toAnswer(q: ClientQuestion, d: Draft): SurveyAnswer | null {
  if (q.type === "score") return d.score === undefined ? null : { question_id: q.id, score: d.score };
  if (q.type === "choice") {
    if (!d.choice) return null;
    if (d.choice === "other") {
      const text = d.other?.trim();
      return text ? { question_id: q.id, choice: "other", text } : null;
    }
    return { question_id: q.id, choice: d.choice };
  }
  const text = d.text?.trim();
  return text ? { question_id: q.id, text } : null;
}

/**
 * The survey bottom sheet on the Files tab. Never blocks anything: Skip and the
 * close button are always there. Answers are kept until the last question, then
 * sent together; skipping part-way sends what was already answered first.
 */
export function SurveySheetView({ survey, onAnswer, onSkip }: {
  survey: ClientSurvey;
  onAnswer: (answers: SurveyAnswer[]) => void;
  onSkip: (answers: SurveyAnswer[]) => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const pad = useSheetBottomPad();
  const lift = useKeyboardLift();
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState<SurveyAnswer[]>([]);
  const [draft, setDraft] = useState<Draft>({});

  const total = survey.questions.length;
  const q = survey.questions[index];
  if (!q) return null;
  const current = toAnswer(q, draft);
  const last = index === total - 1;
  const showsHint = q.type === "text" || (q.type === "choice" && draft.choice === "other");

  const advance = () => {
    if (!current) return;
    const all = [...done, current];
    if (last) { onAnswer(all); return; }
    setDone(all);
    setDraft({});
    setIndex(index + 1);
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => onSkip(done)}>
      <View className="flex-1 justify-end bg-black/40">
        <View className="rounded-t-2xl bg-card px-5 pt-4" style={{ paddingBottom: pad + lift }} onAccessibilityEscape={() => onSkip(done)}>
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-1.5">
              <Icon name="chatbubble-ellipses-outline" size={15} color={tokens.primary} />
              <Text className="text-xs text-primary" style={{ fontFamily: fonts.bold }}>{t("feedback.label.quickQuestion")}</Text>
            </View>
            <View className="flex-row items-center gap-3">
              {total > 1 ? (
                <Text className="text-xs text-muted-foreground">
                  {t("feedback.label.questionProgress", { current: localDigits(index + 1), total: localDigits(total) })}
                </Text>
              ) : null}
              <IconButton
                testID="survey-close"
                accessibilityLabel={t("feedback.accessibility.dismiss")}
                hitSlop={12}
                onPress={() => onSkip(done)}
                icon="close"
                size={20}
                color={tokens.mutedForeground}
              />
            </View>
          </View>

          <ScrollView className="max-h-96" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text className="mt-3 text-base text-foreground" style={{ fontFamily: fonts.bold }}>{q.prompt}</Text>

            <View className="mt-3">
              {q.type === "score" ? (
                <>
                  <View accessibilityLabel={t("feedback.accessibility.score")} className="gap-2">
                    {[SCORES.slice(0, 6), SCORES.slice(6)].map((row, r) => (
                      <View key={r} testID={`score-row-${r}`} className="flex-row gap-2">
                        {row.map((n) => {
                          const selected = draft.score === n;
                          return (
                            <Pressable
                              key={n}
                              testID={`score-${n}`}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                              onPress={() => setDraft({ score: n })}
                              className={"min-h-11 flex-1 items-center justify-center rounded-md border " + (selected ? "border-primary bg-primary" : "border-border bg-card")}
                            >
                              <Text className={"text-base " + (selected ? "text-primary-foreground" : "text-foreground")}>{localDigits(n)}</Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    ))}
                  </View>
                  <View className="mt-1.5 flex-row justify-between">
                    <Text className="text-[11px] text-muted-foreground">{t("feedback.label.notLikely")}</Text>
                    <Text className="text-[11px] text-muted-foreground">{t("feedback.label.veryLikely")}</Text>
                  </View>
                </>
              ) : null}

              {q.type === "choice" ? (
                <View accessibilityRole="radiogroup" className="gap-2">
                  {(q.options ?? []).map((o) => (
                    <ChoiceRow key={o.id} label={o.label} selected={draft.choice === o.id} onSelect={() => setDraft({ choice: o.id })} />
                  ))}
                  {q.allow_other ? (
                    <>
                      <ChoiceRow
                        label={t("feedback.label.other")}
                        selected={draft.choice === "other"}
                        onSelect={() => setDraft({ choice: "other", other: draft.other })}
                      />
                      {draft.choice === "other" ? (
                        <TextInput
                          autoFocus
                          maxLength={TEXT_MAX}
                          value={draft.other ?? ""}
                          onChangeText={(v) => setDraft({ choice: "other", other: v })}
                          accessibilityLabel={t("feedback.label.other")}
                          className="rounded-lg border border-border bg-background px-3 py-2 text-base text-foreground"
                          style={{ fontFamily: fonts.regular, ...inputStartAlign() }}
                        />
                      ) : null}
                    </>
                  ) : null}
                </View>
              ) : null}

              {q.type === "text" ? (
                <TextInput
                  value={draft.text ?? ""}
                  onChangeText={(v) => setDraft({ text: v })}
                  placeholder={t("feedback.placeholder.whatIsOnYourMind")}
                  placeholderTextColor={tokens.mutedForeground}
                  multiline
                  maxLength={TEXT_MAX}
                  accessibilityLabel={q.prompt}
                  className="min-h-20 rounded-xl border border-border bg-background px-3 py-2 text-base text-foreground"
                  style={{ fontFamily: fonts.regular, textAlignVertical: "top", ...inputStartAlign() }}
                />
              ) : null}

              {showsHint ? (
                <Text className="mt-1.5 text-xs text-muted-foreground">{t("feedback.description.pleaseDontIncludePersonalDetails")}</Text>
              ) : null}
            </View>
          </ScrollView>

          <View className="mt-4 gap-1">
            <Button
              testID="survey-next"
              title={last ? t("feedback.action.send") : t("feedback.action.next")}
              onPress={advance}
              disabled={!current}
            />
            <Button testID="survey-skip" title={t("feedback.action.skip")} variant="ghost" onPress={() => onSkip(done)} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function ChoiceRow({ label, selected, onSelect }: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onSelect}
      className={"flex-row items-center gap-3 rounded-lg border px-3 py-3 " + (selected ? "border-primary bg-secondary" : "border-border bg-card")}
    >
      <View className={"h-4 w-4 rounded-full border " + (selected ? "border-[5px] border-primary" : "border-muted-foreground")} />
      <Text className="flex-1 text-sm text-foreground">{label}</Text>
    </Pressable>
  );
}

/** Mounted on the Files tab: asks the API when it is time and shows the sheet. */
export function SurveySheet() {
  const { survey, onAnswer, onSkip } = useSurvey();
  if (!survey) return null;
  return <SurveySheetView key={survey.id} survey={survey} onAnswer={onAnswer} onSkip={onSkip} />;
}
