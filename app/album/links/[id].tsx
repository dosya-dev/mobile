// /album/links/[id]: Link activity for one album (the id is the album's).
// The album's links as chips (live first, revoked links stay readable for
// their 30 days), the picked link's counts, and its comments on every photo,
// oldest first within the loaded window (chat order, the newest at the
// bottom; the server pages newest first and "Load older" on top fetches the
// page before). What the caller may do comes only from the link's server
// `can` block: with `moderate` the box at the bottom replies on the whole
// album's thread, and a comment's ⋯ menu offers Reply (on that comment's
// own thread - its photo, or the album), Delete comment (confirm) and, on a
// visitor's comment, Block or Unblock (Unblock hidden for a visitor blocked
// only through the album owner's account block). Visitor emails come only
// to owner and editors (the server leaves them out for anyone else).
//
// Comment text and names are what visitors typed: drawn as plain Text,
// never linked and never parsed. Mirrors web's link-activity-panel.tsx.
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams } from "expo-router";
import { ActionSheet, type SheetAction } from "@/ui/ActionSheet";
import { Button } from "@/ui/Button";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { IconButton } from "@/ui/IconButton";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { inputStartAlign } from "@/lib/direction";
import { formatRelative, formatShortDate } from "@/lib/format-locale";
import type { AlbumLink, LinkComment } from "@/album/api";
import { useAlbum, useAlbumLinks, useAlbumLinkWrites, useLinkComments } from "@/album/hooks";
import { useAlbumLinksEnabled, useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { EmptyState, ErrorState } from "@/ui/EmptyState";

/** Live links first, then the rest, newest first within each. */
function ordered(links: AlbumLink[]): AlbumLink[] {
  return [...links].sort((a, b) => Number(b.live) - Number(a.live) || b.created_at - a.created_at);
}

export default function LinkActivityScreen() {
  const t = useT();
  const { tokens } = useColorTheme();
  // `link`: the link a notification named (/album/:id?activity=:linkId, see notifications/actionPath.ts).
  const { id, link: linkParam } = useLocalSearchParams<{ id: string; link?: string }>();
  const albumId = id ?? "";
  const { wsId } = useAlbumWorkspace();
  const linksOn = useAlbumLinksEnabled();
  const album = useAlbum(wsId, albumId);
  const links = useAlbumLinks(wsId, albumId, linksOn);
  const writes = useAlbumLinkWrites(wsId, albumId);

  const list = useMemo(() => ordered(links.data ?? []), [links.data]);
  const [picked, setPicked] = useState<string | null>(typeof linkParam === "string" && linkParam ? linkParam : null);
  useEffect(() => {
    if (list.length > 0 && !list.some((l) => l.id === picked)) setPicked(list[0].id);
  }, [list, picked]);
  const link = list.find((l) => l.id === picked) ?? null;

  const thread = useLinkComments(wsId, albumId, link?.id ?? null);
  // Pages come newest first: reversed, the loaded window reads oldest first.
  const comments = useMemo(() => (thread.data?.pages.flatMap((p) => p.comments) ?? []).slice().reverse(), [thread.data]);

  const [reply, setReply] = useState("");
  /** The comment a reply answers (its thread: its photo, or the album); null replies on the album's thread. */
  const [replyTo, setReplyTo] = useState<LinkComment | null>(null);
  useEffect(() => { setReplyTo(null); }, [link?.id]);
  const [menuFor, setMenuFor] = useState<LinkComment | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "delete" | "block"; comment: LinkComment } | null>(null);

  const fail = () => toast(t("album.links.error"), "error");
  const sendReply = () => {
    const body = reply.trim();
    if (!body || !link) return;
    const fileId = replyTo?.file_id ?? undefined;
    writes.reply.mutate({ linkId: link.id, body, fileId }, { onSuccess: () => { setReply(""); setReplyTo(null); }, onError: fail });
  };
  const onConfirm = () => {
    const c = confirm;
    setConfirm(null);
    if (!c || !link) return;
    if (c.kind === "delete") writes.remove.mutate({ linkId: link.id, commentId: c.comment.id }, { onError: fail });
    else if (c.comment.author.kind === "visitor") {
      writes.block.mutate({ linkId: link.id, visitorId: c.comment.author.visitor_id, blocked: true }, { onError: fail });
    }
  };

  const actions: SheetAction[] = [];
  if (menuFor && link && link.can.moderate) {
    const c = menuFor;
    actions.push({ label: t("album.links.reply"), icon: "arrow-undo-outline", onPress: () => setReplyTo(c) });
    actions.push({ label: t("album.links.delete"), icon: "trash-outline", destructive: true, onPress: () => setConfirm({ kind: "delete", comment: c }) });
    if (c.author.kind === "visitor") {
      const visitorId = c.author.visitor_id;
      if (c.author.blocked && c.author.blocked_via === "account") {
        // Blocked through the album owner's account block only: nothing here lifts it.
      } else if (c.author.blocked) {
        actions.push({ label: t("album.links.unblock"), icon: "person-add-outline", onPress: () => writes.block.mutate({ linkId: link.id, visitorId, blocked: false }, { onError: fail }) });
      } else {
        actions.push({ label: t("album.links.block"), icon: "ban-outline", destructive: true, onPress: () => setConfirm({ kind: "block", comment: c }) });
      }
    }
  }

  let body;
  if (!wsId || links.isLoading || album.isLoading) {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="link-activity-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (!linksOn) {
    // Album links are switched off here: nothing to retry.
    body = <AlbumEmpty testID="link-activity-off" icon="link-outline" title={t("album.links.notAvailable")} />;
  } else if (links.isError || album.isError) {
    body = (
      <ErrorState
        testID="link-activity-error"
        icon="link-outline"
        cards="photos"
        body={t("album.memories.errorBody")}
        onRetry={() => { void links.refetch(); void album.refetch(); }}
      />
    );
  } else if (!link) {
    body = <AlbumEmpty testID="link-activity-empty" icon="link-outline" title={t("album.links.noLinksTitle")} description={t("album.links.noLinksBody")} />;
  } else {
    const canWrite = link.can.moderate;
    body = (
      <>
        {list.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="max-h-14 grow-0" contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 10 }}>
            {list.map((l) => {
              const on = l.id === link.id;
              const label = `${l.title || formatShortDate(l.created_at)} · ${l.revoked ? t("album.links.revoked") : l.live ? t("album.links.live") : ""}`.replace(/ · $/, "");
              return (
                <Pressable
                  key={l.id}
                  testID={`link-chip-${l.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={label}
                  onPress={() => setPicked(l.id)}
                  className={"h-9 justify-center rounded-full border px-3 " + (on ? "border-primary bg-primary" : "border-border")}
                >
                  <Text className={"text-[13px] " + (on ? "text-primary-foreground" : "text-foreground")} style={{ fontFamily: fonts.medium }} numberOfLines={1}>{label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
        <View className="px-4 pb-2 pt-1">
          <Text testID="link-activity-counts" className="text-xs text-muted-foreground">
            {t("album.links.counts", { views: link.counts.views, comments: link.counts.comments, hearts: link.counts.hearts })}
            {link.revoked ? ` · ${t("album.links.revoked")}` : ""}
          </Text>
        </View>
        <FlatList
          testID="link-activity-list"
          data={comments}
          keyExtractor={(c) => c.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10, flexGrow: 1 }}
          ListHeaderComponent={thread.hasNextPage ? (
            <View className="items-center py-1">
              <Button
                testID="link-activity-load-older"
                title={t("album.links.loadOlder")}
                variant="ghost"
                loading={thread.isFetchingNextPage}
                onPress={() => { if (!thread.isFetchingNextPage) void thread.fetchNextPage(); }}
              />
            </View>
          ) : null}
          ListEmptyComponent={
            thread.isLoading ? <ActivityIndicator className="py-6" /> : thread.isError ? (
              <ErrorState
                testID="link-activity-comments-error"
                compact
                inset={false}
                icon="chatbubble-ellipses-outline"
                cards="rows"
                body={t("album.memories.errorBody")}
                onRetry={() => void thread.refetch()}
              />
            ) : (
              <EmptyState
                testID="link-activity-no-comments"
                compact
                inset={false}
                icon="chatbubble-ellipses-outline"
                cards="rows"
                title={t("album.links.noComments")}
                body={t("album.links.noCommentsBody")}
              />
            )
          }
          renderItem={({ item }) => <CommentRow comment={item} onMore={canWrite ? () => setMenuFor(item) : undefined} />}
        />
        {canWrite ? (
          <View className="gap-1 border-t border-border bg-card px-4 py-2">
          <View className="flex-row items-center gap-2">
            <Text testID="link-activity-reply-target" className="min-w-0 flex-1 text-[11px] text-muted-foreground" numberOfLines={1}>
              {replyTo ? t("album.links.replyingTo", { name: replyTo.author.name }) : t("album.links.replyAlbum")}
            </Text>
            {replyTo ? (
              <IconButton
                testID="link-activity-reply-cancel"
                accessibilityLabel={t("common.cancel")}
                icon="close"
                size={16}
                color={tokens.mutedForeground}
                onPress={() => setReplyTo(null)}
              />
            ) : null}
          </View>
          <View className="flex-row items-end gap-2">
            <TextInput
              testID="link-activity-reply"
              value={reply}
              onChangeText={setReply}
              placeholder={t("album.links.replyPlaceholder")}
              placeholderTextColor={tokens.mutedForeground}
              accessibilityLabel={replyTo ? t("album.links.replyingTo", { name: replyTo.author.name }) : t("album.links.replyAlbum")}
              multiline
              maxLength={1000}
              className="max-h-28 min-h-[40px] flex-1 rounded-2xl border border-border bg-background px-3 py-2 text-foreground"
              style={{ fontFamily: fonts.regular, ...inputStartAlign() }}
            />
            <Button testID="link-activity-send" title={t("album.links.reply")} onPress={sendReply} loading={writes.reply.isPending} disabled={!reply.trim()} />
          </View>
          </View>
        ) : null}
      </>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: t("album.links.activity") }} />
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={Platform.OS === "ios" ? 96 : 0}>
        {body}
      </KeyboardAvoidingView>
      <ActionSheet visible={!!menuFor} onClose={() => setMenuFor(null)} actions={actions} />
      <ConfirmDialog
        visible={!!confirm}
        title={t("common.heading.areYouSure")}
        message={confirm?.kind === "block" ? t("album.links.blockHint") : t("album.links.deleteConfirm")}
        confirmLabel={confirm?.kind === "block" ? t("album.links.block") : t("album.links.delete")}
        destructive
        onConfirm={onConfirm}
        onCancel={() => setConfirm(null)}
      />
    </SafeAreaView>
  );
}

function Mark({ label, tone = "muted" }: { label: string; tone?: "muted" | "primary" | "warn" }) {
  const { tokens } = useColorTheme();
  const color = tone === "primary" ? tokens.primaryText : tone === "warn" ? tokens.destructive : tokens.mutedForeground;
  return (
    <View className="rounded-full border px-1.5 py-px" style={{ borderColor: color }}>
      <Text className="text-[10px]" style={{ color, fontFamily: fonts.medium }}>{label}</Text>
    </View>
  );
}

function CommentRow({ comment, onMore }: { comment: LinkComment; onMore?: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  const a = comment.author;
  return (
    <View testID={`link-comment-${comment.id}`} className={"rounded-xl bg-card p-3" + (a.kind === "visitor" && a.blocked ? " opacity-60" : "")}>
      <View className="flex-row items-start gap-2">
        <View className="min-w-0 flex-1">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-sm text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{a.name}</Text>
            {a.kind === "member" ? <Mark label={t("album.links.ownerMark")} tone="primary" /> : null}
            {a.kind === "visitor" && a.dosya_user ? <Mark label={t("album.links.dosyaUser")} /> : null}
            {a.kind === "visitor" && a.blocked ? <Mark label={t("album.links.blocked")} tone="warn" /> : null}
          </View>
          {a.kind === "visitor" && a.email ? (
            <Text testID={`link-comment-email-${comment.id}`} className="text-xs text-muted-foreground" numberOfLines={1}>{a.email}</Text>
          ) : null}
          <Text className="text-[11px] text-muted-foreground">{formatRelative(comment.created_at)}</Text>
        </View>
        {onMore ? (
          <IconButton
            testID={`link-comment-more-${comment.id}`}
            accessibilityLabel={t("album.links.more")}
            icon="ellipsis-horizontal"
            size={18}
            color={tokens.mutedForeground}
            onPress={onMore}
          />
        ) : null}
      </View>
      {/* Plain text only: what a visitor typed is never linked or parsed. */}
      <Text testID={`link-comment-body-${comment.id}`} className="mt-1.5 text-sm leading-5 text-foreground" selectable>{comment.body}</Text>
    </View>
  );
}
