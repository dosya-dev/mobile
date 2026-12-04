import { useState } from "react";
import { Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/api";
import { Text } from "@/ui/Text";
import { Icon } from "@/ui/Icon";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { inputStartAlign } from "@/lib/direction";
import { useMe, ME_KEY } from "@/profile/hooks";
import type { MessageKey } from "@/i18n/keys";

/**
 * The answers, in the order shown, "other" last. The API's list
 * (apps/api/src/lib/heard-from.ts) is the source of truth; its unit test reads
 * this array and fails if the two drift, because an id the API does not know
 * is refused with a 400.
 */
export const HEARD_FROM = [
  "search",
  "ai",
  "youtube",
  "social",
  "community",
  "friend",
  "review_site",
  "app_store",
  "article",
  "ad",
  "other",
] as const;
type HeardFromId = (typeof HEARD_FROM)[number];

const LABELS: Record<HeardFromId, MessageKey> = {
  search: "onboarding.action.heardFromSearch",
  ai: "onboarding.action.heardFromAi",
  youtube: "onboarding.action.heardFromYoutube",
  social: "onboarding.action.heardFromSocial",
  community: "onboarding.action.heardFromCommunity",
  friend: "onboarding.action.heardFromFriend",
  review_site: "onboarding.action.heardFromReviewSite",
  app_store: "onboarding.action.heardFromAppStore",
  article: "onboarding.action.heardFromArticle",
  ad: "onboarding.action.heardFromAd",
  other: "onboarding.action.heardFromOther",
};

const DETAIL_MAX = 200;

/**
 * "Where did you hear about dosya?" as a card on the last onboarding screens.
 *
 * Optional in every sense: nothing is pre-selected, Done ignores it, and a
 * failed save says nothing. Hidden once /api/me says it was answered on any
 * app (the web welcome tour asks too), and while /api/me has not answered,
 * so nobody is asked twice. A select row ("Choose one") opens a sheet of the
 * answers; picking one saves it and a later pick replaces it.
 */
export function HeardFrom() {
  const t = useT();
  const { tokens } = useColorTheme();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const [picked, setPicked] = useState<HeardFromId | null>(null);
  const [detail, setDetail] = useState("");
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);
  const sheetPad = useSheetBottomPad();

  // Once this person taps an answer the card stays, even after the /api/me
  // refetch below reports it answered, so they can change it or type "Other".
  const show = picked !== null || (me !== undefined && me.heard_from_answered !== true);
  if (!show) return null;

  const save = async (answer: HeardFromId, text?: string) => {
    setSaved(false);
    try {
      await apiRequest("/api/onboarding", {
        method: "PATCH",
        body: answer === "other" && text ? { heard_from: answer, heard_from_detail: text } : { heard_from: answer },
      });
      setSaved(true);
      void qc.invalidateQueries({ queryKey: ME_KEY });
    } catch { /* optional question: a lost answer is not worth an error */ }
  };

  return (
    <View testID="heard-from" className="mt-4 rounded-2xl border border-border bg-card p-4">
      <Text className="text-base text-foreground" style={{ fontFamily: fonts.medium }}>
        {t("onboarding.label.whereDidYouHearAboutDosya")}
      </Text>
      <Text className="mt-0.5 text-xs text-muted-foreground" style={{ fontFamily: fonts.regular }}>
        {t("onboarding.description.heardFromOptional")}
      </Text>
      <Pressable
        testID="heard-from-select"
        accessibilityRole="button"
        accessibilityLabel={t("onboarding.label.whereDidYouHearAboutDosya")}
        accessibilityValue={{ text: picked ? t(LABELS[picked]) : t("onboarding.placeholder.heardFromChoose") }}
        onPress={() => setOpen(true)}
        className="mt-3 min-h-11 flex-row items-center justify-between rounded-lg border border-border bg-background px-3"
      >
        <Text
          className={"flex-1 text-base " + (picked ? "text-foreground" : "text-muted-foreground")}
          style={{ fontFamily: fonts.regular }}
          numberOfLines={1}
        >
          {picked ? t(LABELS[picked]) : t("onboarding.placeholder.heardFromChoose")}
        </Text>
        <Icon name="chevron-down" size={18} color={tokens.mutedForeground} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <View className="flex-1 justify-end bg-black/40">
          {/* Sibling scrim behind the list, not a wrapper around it: a
              wrapping Pressable reads the whole list as one "close" element. */}
          <Pressable
            className="absolute inset-0"
            onPress={() => setOpen(false)}
            accessibilityRole="button"
            accessibilityLabel={t("common.close")}
            testID="heard-from-backdrop"
          />
          <View
            className="rounded-t-2xl bg-card p-2"
            style={{ paddingBottom: sheetPad }}
            accessibilityViewIsModal
            onAccessibilityEscape={() => setOpen(false)}
          >
            <Text className="px-4 pb-1 pt-3 text-sm text-muted-foreground" style={{ fontFamily: fonts.medium }}>
              {t("onboarding.label.whereDidYouHearAboutDosya")}
            </Text>
            <ScrollView className="max-h-96" showsVerticalScrollIndicator={false}>
              {HEARD_FROM.map((id) => {
                const selected = picked === id;
                return (
                  <Pressable
                    key={id}
                    testID={`heard-from-${id}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => { setOpen(false); setPicked(id); void save(id); }}
                    className="min-h-12 flex-row items-center justify-between px-4 py-3"
                  >
                    <Text className="text-base text-foreground" style={{ fontFamily: selected ? fonts.medium : fonts.regular }}>
                      {t(LABELS[id])}
                    </Text>
                    {selected ? <Icon name="checkmark" size={20} color={tokens.primary} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
      {picked === "other" ? (
        <View className="mt-3 flex-row items-center gap-2">
          <TextInput
            testID="heard-from-detail"
            value={detail}
            maxLength={DETAIL_MAX}
            onChangeText={(v) => { setDetail(v); setSaved(false); }}
            onSubmitEditing={() => { if (detail.trim()) void save("other", detail.trim()); }}
            returnKeyType="done"
            placeholder={t("onboarding.placeholder.heardFromWhere")}
            placeholderTextColor={tokens.mutedForeground}
            accessibilityLabel={t("onboarding.placeholder.heardFromWhere")}
            className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-base text-foreground"
            style={{ fontFamily: fonts.regular, ...inputStartAlign() }}
          />
          <Pressable
            testID="heard-from-save"
            accessibilityRole="button"
            accessibilityState={{ disabled: !detail.trim() }}
            disabled={!detail.trim()}
            onPress={() => { void save("other", detail.trim()); }}
            className={"min-h-10 justify-center rounded-lg border border-border px-3 " + (detail.trim() ? "" : "opacity-50")}
          >
            <Text className="text-sm text-foreground" style={{ fontFamily: fonts.medium }}>{t("common.save")}</Text>
          </Pressable>
        </View>
      ) : null}
      {saved ? (
        <Text testID="heard-from-thanks" accessibilityLiveRegion="polite" className="mt-2 text-xs text-muted-foreground" style={{ fontFamily: fonts.regular }}>
          {t("onboarding.status.heardFromThanks")}
        </Text>
      ) : null}
    </View>
  );
}
