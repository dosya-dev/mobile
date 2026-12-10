// Pieces of the live chat screen: avatar, bubbles, system lines, rating card and
// the past-conversations list. Ported from the desktop components
// (apps/desktop/src/renderer/components/support-chat) onto the mobile UI kit.
import { useEffect, useState } from "react";
import { FlatList, Modal, Pressable, TextInput, View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/ui/Text";
import { Icon } from "@/ui/Icon";
import { DosyaLogo } from "@/ui/brand-icons";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useLocale, useT } from "@/lib/i18n";
import { EmptyState, ErrorState } from "@/ui/EmptyState";
import { inputStartAlign } from "@/lib/direction";
import { chatAttachmentSource, personaAvatarUri } from "./api";
import { useSupportChat, type ThreadMessage } from "./store";
import type { ChatMessage, Persona, Rating } from "./types";
import { IconButton } from "@/ui/IconButton";

/** Who is answering: the persona's photo when there is one, otherwise the dosya mark. */
export function SupportAvatar({ persona, size = 28 }: { persona: Pick<Persona, "avatar_url"> | null; size?: number }) {
  const { tokens } = useColorTheme();
  if (persona?.avatar_url) {
    return (
      <ExpoImage
        source={{ uri: personaAvatarUri(persona.avatar_url) }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        accessibilityIgnoresInvertColors
      />
    );
  }
  return (
    <View
      testID="support-logo-avatar"
      className="items-center justify-center rounded-full border border-border bg-background"
      style={{ width: size, height: size }}
    >
      <DosyaLogo size={Math.round(size * 0.62)} color={tokens.foreground} />
    </View>
  );
}

/** Green presence dot: support always reads as available. */
export function OnlineDot() {
  const { tokens } = useColorTheme();
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tokens.brandText }} />;
}

export function Bubble({ message: m, status }: { message: ThreadMessage; status: string | null }) {
  const own = m.author_type === "user";
  return (
    <View className={"max-w-[85%] flex-row gap-2 " + (own ? "self-end" : "self-start")}>
      {!own ? <SupportAvatar persona={m.persona ?? null} size={24} /> : null}
      <View className={"shrink " + (own ? "items-end" : "items-start")}>
        <View className={"rounded-2xl px-3 py-2 " + (own ? "bg-primary" : "border border-border bg-secondary")}>
          {m.body ? (
            <Text className={"text-[15px] " + (own ? "text-primary-foreground" : "text-foreground")} style={{ fontFamily: fonts.regular }}>
              {m.body}
            </Text>
          ) : null}
          {m.previews
            ? m.previews.map((p) => (
                <ExpoImage key={p.key} source={{ uri: p.url }} style={{ width: 180, height: 180, borderRadius: 10, marginTop: 6 }} contentFit="cover" />
              ))
            : m.attachments.map((a) => (
                <ExpoImage key={a.id} source={chatAttachmentSource(a.id)} style={{ width: 180, height: 180, borderRadius: 10, marginTop: 6 }} contentFit="cover" />
              ))}
        </View>
        {status ? <Text className="mt-0.5 px-1 text-[11px] text-muted-foreground">{status}</Text> : null}
      </View>
    </View>
  );
}

export function SystemLine({ message: m }: { message: ChatMessage }) {
  const t = useT();
  let text = m.body;
  if (m.kind === "ticket_created") {
    text = t("support-chat.description.weOpenedTicketTicketnumberForThis", { ticketNumber: String(m.meta?.ticket_number ?? "") });
  } else if (m.kind === "persona_joined") {
    const who = m.meta?.persona_name;
    if (typeof who === "string" && who) text = t("support-chat.description.personaJoinedTheConversation", { name: who });
  } else if (m.kind === "closed") {
    text = t("support-chat.label.conversationEnded");
  }
  return <Text className="my-1 self-center text-center text-xs text-muted-foreground">{text}</Text>;
}

const MAX_COMMENT = 500;

/**
 * A one-line "how was it" ask under an ended conversation: stars and Skip.
 * Picking stars opens "was it solved" and an optional note. A saved rating
 * shows as a short thanks line; an unrated conversation past the 7-day window
 * shows nothing.
 */
export function RatingCard({ name, rating, closed, onRate, onSkip }: {
  name: string | null;
  rating: Rating | null;
  closed: boolean;
  onRate: (stars: number, solved: boolean, comment: string) => Promise<void>;
  /** Hides the ask for this conversation (the active one only). */
  onSkip?: () => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const [stars, setStars] = useState(0);
  const [solved, setSolved] = useState<boolean | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const starLabel = (n: number) => t("support-chat.label.starsOutOfFive", { count: n });

  if (rating) {
    return (
      <View testID="support-chat-rating" className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
        <View className="flex-row items-center gap-0.5" accessible accessibilityRole="image" accessibilityLabel={starLabel(rating.stars)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <Icon key={n} name={n <= rating.stars ? "star" : "star-outline"} size={14} color={n <= rating.stars ? "#fbbf24" : tokens.mutedForeground} />
          ))}
        </View>
        <Text className="text-xs text-muted-foreground">{rating.solved ? t("support-chat.label.solved") : t("support-chat.label.notSolved")}</Text>
        <Text className="text-xs text-muted-foreground">{t("support-chat.feedback.thanksForYourFeedback")}</Text>
      </View>
    );
  }
  if (closed) return null;

  const heading = name ? t("support-chat.heading.howWasYourChatWithName", { name }) : t("support-chat.heading.howWasYourChat");
  const canSend = !!stars && solved !== null && !busy;
  const submit = async () => {
    if (!canSend) return;
    setBusy(true);
    try { await onRate(stars, solved as boolean, comment); } finally { setBusy(false); }
  };
  const pill = (active: boolean) => "rounded-full border px-3 py-1.5 " + (active ? "border-primary bg-primary" : "border-border");

  return (
    <View testID="support-chat-rating" className="gap-2">
      <View className="flex-row items-center gap-2">
        <Text className="flex-1 text-xs text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{heading}</Text>
        <View className="flex-row" accessibilityRole="radiogroup" accessibilityLabel={heading}>
          {[1, 2, 3, 4, 5].map((n) => (
            <Pressable
              key={n}
              accessibilityRole="radio"
              accessibilityState={{ checked: stars === n }}
              accessibilityLabel={starLabel(n)}
              hitSlop={4}
              className="px-0.5"
              onPress={() => setStars(n)}
            >
              <Icon name={n <= stars ? "star" : "star-outline"} size={20} color={n <= stars ? "#fbbf24" : tokens.mutedForeground} />
            </Pressable>
          ))}
        </View>
        {onSkip ? (
          <Pressable testID="support-chat-rating-skip" accessibilityRole="button" hitSlop={8} className="px-1" onPress={onSkip}>
            <Text className="text-xs text-muted-foreground">{t("support-chat.action.skip")}</Text>
          </Pressable>
        ) : null}
      </View>
      {stars > 0 ? (
        <>
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 text-xs text-muted-foreground">{t("support-chat.label.wasYourIssueSolved")}</Text>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: solved === true }} className={pill(solved === true)} onPress={() => setSolved(true)}>
              <Text className={"text-xs " + (solved === true ? "text-primary-foreground" : "text-foreground")}>{t("common.yes")}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: solved === false }} className={pill(solved === false)} onPress={() => setSolved(false)}>
              <Text className={"text-xs " + (solved === false ? "text-primary-foreground" : "text-foreground")}>{t("common.no")}</Text>
            </Pressable>
          </View>
          <TextInput
            testID="support-chat-rating-comment"
            value={comment}
            onChangeText={setComment}
            maxLength={MAX_COMMENT}
            multiline
            placeholder={t("support-chat.placeholder.anythingElseOptional")}
            placeholderTextColor={tokens.mutedForeground}
            className="min-h-12 rounded-xl bg-secondary px-3 py-2 text-sm text-foreground"
            style={{ fontFamily: fonts.regular, ...inputStartAlign() }}
          />
          <Pressable
            testID="support-chat-rate"
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={() => void submit()}
            className={"self-end rounded-lg px-3 py-1.5 " + (canSend ? "bg-primary" : "bg-secondary")}
          >
            <Text className={"text-xs " + (canSend ? "text-primary-foreground" : "text-muted-foreground")} style={{ fontFamily: fonts.medium }}>
              {t("support-chat.action.sendRating")}
            </Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

/** Past and current conversations, newest first, as a sheet over the chat. */
export function ConversationList({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const t = useT();
  const { locale } = useLocale();
  const { tokens } = useColorTheme();
  const history = useSupportChat((s) => s.history);
  const historyFailed = useSupportChat((s) => s.historyFailed);
  const loadHistory = useSupportChat((s) => s.loadHistory);
  const viewConversation = useSupportChat((s) => s.viewConversation);
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

  useEffect(() => { if (visible) void loadHistory(); }, [visible, loadHistory]);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-background" onAccessibilityEscape={onClose}>
        <View className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <Text className="text-base text-foreground" style={{ fontFamily: fonts.medium }}>{t("support-chat.action.conversations")}</Text>
          <IconButton accessibilityLabel={t("support-chat.action.close")} hitSlop={10} onPress={onClose} icon="close" size={22} color={tokens.mutedForeground} />
        </View>
        <FlatList
          data={history}
          keyExtractor={(c) => c.id}
          contentContainerStyle={{ flexGrow: 1 }}
          ListEmptyComponent={historyFailed ? (
            <ErrorState
              testID="support-history-error"
              icon="chatbubble-ellipses-outline"
              cards="rows"
              title={t("support-chat.error.weCouldntLoadYourConversations")}
              onRetry={() => void loadHistory()}
            />
          ) : (
            <EmptyState
              testID="support-history-empty"
              icon="chatbubble-ellipses-outline"
              cards="rows"
              title={t("support-chat.label.noConversationsYet")}
              body={t("support-chat.description.yourChatsWithUsShowUpHere")}
            />
          )}
          renderItem={({ item: c }) => (
            <Pressable
              accessibilityRole="button"
              className="flex-row items-center gap-3 border-b border-border px-4 py-3"
              onPress={() => { void viewConversation(c.id); onClose(); }}
            >
              <SupportAvatar persona={c.persona} size={28} />
              <View className="flex-1">
                <Text className="text-sm text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>
                  {c.title || t("support-chat.label.conversation")}
                </Text>
                <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                  {c.persona ? `${c.persona.name} · ` : ""}{fmt.format(new Date(c.started_at * 1000))}
                </Text>
              </View>
              {c.rating ? (
                <View className="flex-row items-center gap-0.5" accessibilityLabel={t("support-chat.label.starsOutOfFive", { count: c.rating.stars })}>
                  <Icon name="star" size={14} color="#fbbf24" />
                  <Text className="text-xs text-muted-foreground">{c.rating.stars}</Text>
                </View>
              ) : null}
            </Pressable>
          )}
        />
      </SafeAreaView>
    </Modal>
  );
}
