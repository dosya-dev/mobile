import { ActivityIndicator, Modal, Pressable, ScrollView, Switch, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Avatar } from "@/ui/Avatar";
import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { SheetHandle } from "@/ui/SheetHandle";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { InlineEmptyState } from "@/ui/EmptyState";
import { useT } from "@/lib/i18n";
import { memberRefusal, useMemberDraft } from "@/sharing/useMemberDraft";
import { getTeam } from "@/workspace/api";
import type { AlbumMember } from "../api";
import { useAlbumMutations, useRereadAlbum } from "../hooks";

/**
 * Who can see an album. "Everyone in <workspace>" shares it with the whole
 * workspace to look at; each person ticked can also add photos. Nobody ticked
 * and the switch off is a private album ("Only you see this album"). A save
 * sends the list next to the one it was made on, so it changes only what was
 * changed here, whatever another window saved meanwhile (useMemberDraft). When
 * the server refuses it, the sheet says why and goes on from the list as it is
 * by then.
 */
export function MembersSheet({ visible, wsId, workspaceName, albumId, ownerId, members, onClose }: {
  visible: boolean;
  wsId: string;
  workspaceName: string;
  albumId: string;
  ownerId: string;
  members: AlbumMember[];
  onClose: () => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const pad = useSheetBottomPad();
  // Same key as the Team screen, so the two share one cache. Asked again at
  // every opening: names read earlier do not know somebody who joined since.
  const team = useQuery({ queryKey: ["team", wsId], enabled: visible, queryFn: () => getTeam(wsId), staleTime: 0 });
  const m = useAlbumMutations(wsId);
  const saving = m.setMembers.isPending;
  const reread = useRereadAlbum(wsId, albumId, visible);
  const draft = useMemberDraft(visible, members, saving);
  const { base, everyone, picked } = draft;

  const people = (team.data?.members ?? []).filter((p) => p.user_id !== ownerId);
  // Somebody ticked again keeps the role they had: this sheet does not show it.
  const toggle = (userId: string, on: boolean) => draft.setPerson(userId, on ? base.find((x) => x.principal_id === userId)?.role ?? "contributor" : null);

  const save = () => {
    const next: AlbumMember[] = [...picked]
      .filter(([id]) => id !== ownerId)
      .map(([id, role]) => ({ principal_type: "user", principal_id: id, role }));
    if (everyone) {
      const kept = base.find((x) => x.principal_type === "workspace")?.role ?? "viewer";
      next.push({ principal_type: "workspace", principal_id: wsId, role: kept });
    }
    m.setMembers.mutate(
      { albumId, members: next, base },
      {
        onSuccess: onClose,
        onError: (e) => {
          const refusal = memberRefusal(e, "album.description.sharingFull");
          toast(refusal?.reason ? t(refusal.reason) : e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
          if (!refusal) return;
          void team.refetch();
          draft.goOn(base, refusal.gone, reread());
        },
      },
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/40">
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityRole="button" accessibilityLabel={t("common.close")} testID="album-members-backdrop" />
        <View testID="album-members-sheet" className="rounded-t-[22px] bg-card" style={{ paddingBottom: pad }} accessibilityViewIsModal onAccessibilityEscape={onClose}>
          <SheetHandle onDismiss={onClose} className="px-5 pt-2.5">
            <Text className="pt-1 text-lg text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{t("album.heading.whoCanSeeIt")}</Text>
            <Text className="pb-3 pt-1 text-sm text-muted-foreground">{t("album.description.peopleYouTickCanSeeTheAlbumAndAddPhotos")}</Text>
          </SheetHandle>
          {/* Nothing can be changed while a save runs, and it looks like it. */}
          <ScrollView className={`max-h-[420px]${saving ? " opacity-60" : ""}`} showsVerticalScrollIndicator={false}>
            <View className="min-h-[56px] flex-row items-center gap-3 px-5 py-2">
              <View className="h-10 w-10 items-center justify-center rounded-full bg-muted">
                <Icon name="people-outline" size={20} color={tokens.foreground} />
              </View>
              <Text className="min-w-0 flex-1 text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={2}>
                {t("album.label.everyoneInWorkspace", { workspace: workspaceName })}
              </Text>
              <Switch
                testID="album-members-everyone"
                value={everyone}
                disabled={saving}
                onValueChange={draft.setEveryone}
                accessibilityLabel={t("album.label.everyoneInWorkspace", { workspace: workspaceName })}
                trackColor={{ true: tokens.primary, false: tokens.input }}
              />
            </View>
            <View className="mx-5 my-1 h-px bg-border" />
            {team.isLoading ? <ActivityIndicator className="py-4" /> : null}
            {team.isError && !team.data ? (
              <View className="px-5 py-2">
                <InlineEmptyState
                  testID="album-members-error"
                  icon="people-outline"
                  cards="rows"
                  error
                  title={t("album.error.couldntLoadPeople")}
                  body={t("common.description.nothingIsLostCheckYourConnectionAndTryAgain")}
                  action={{ label: t("common.action.tryAgain"), onPress: () => void team.refetch() }}
                />
              </View>
            ) : team.data && people.length === 0 ? (
              <View className="px-5 py-2">
                <InlineEmptyState
                  testID="album-members-empty"
                  icon="people-outline"
                  cards="rows"
                  title={t("album.empty.nobodyElseIsInThisWorkspaceYet")}
                  body={t("album.description.invitePeopleToTheWorkspaceThenTickThemHere")}
                />
              </View>
            ) : null}
            {people.map((p) => {
              const on = picked.has(p.user_id);
              return (
                <Pressable
                  key={p.user_id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={p.name || p.email}
                  disabled={saving}
                  onPress={() => toggle(p.user_id, !on)}
                  className="min-h-[56px] flex-row items-center gap-3 px-5 py-2"
                >
                  <Avatar initials={p.name || p.email} color={tokens.muted} textColor={tokens.mutedForeground} size={40} radius={20} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{p.name || p.email}</Text>
                    {p.name ? <Text className="text-xs text-muted-foreground" numberOfLines={1}>{p.email}</Text> : null}
                  </View>
                  <Checkbox testID={`album-member-${p.user_id}`} checked={on} disabled={saving} onChange={(v) => toggle(p.user_id, v)} accessibilityLabel={p.name || p.email} />
                </Pressable>
              );
            })}
          </ScrollView>
          <View className="px-5 pt-3">
            <Button testID="album-members-save" title={t("common.save")} onPress={save} loading={saving} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
