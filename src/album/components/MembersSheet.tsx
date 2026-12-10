import { useEffect, useState } from "react";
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
import { getTeam } from "@/workspace/api";
import type { AlbumMember } from "../api";
import { useAlbumMutations } from "../hooks";

/**
 * Who can see an album. "Everyone in <workspace>" shares it with the whole
 * workspace to look at; each person ticked can also add photos. Nobody ticked
 * and the switch off is a private album ("Only you see this album").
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
  // Same key as the Team screen, so the two share one cache.
  const team = useQuery({ queryKey: ["team", wsId], enabled: visible, queryFn: () => getTeam(wsId) });
  const m = useAlbumMutations(wsId);
  const [everyone, setEveryone] = useState(false);
  const [picked, setPicked] = useState<Map<string, AlbumMember["role"]>>(() => new Map());

  // Start from what the album has each time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setEveryone(members.some((x) => x.principal_type === "workspace"));
    setPicked(new Map(members.filter((x) => x.principal_type === "user").map((x) => [x.principal_id, x.role])));
  }, [visible, members]);

  const people = (team.data?.members ?? []).filter((p) => p.user_id !== ownerId);
  const toggle = (userId: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Map(prev);
      if (on) next.set(userId, prev.get(userId) ?? "contributor");
      else next.delete(userId);
      return next;
    });

  const save = () => {
    // Once the roster loaded, a stored member who left the workspace is
    // dropped (the server refuses the whole list for an id it does not know).
    const inRoster = team.isSuccess ? new Set((team.data?.members ?? []).map((p) => p.user_id)) : null;
    const next: AlbumMember[] = [...picked]
      .filter(([id]) => !inRoster || inRoster.has(id))
      .map(([id, role]) => ({ principal_type: "user", principal_id: id, role }));
    if (everyone) {
      const kept = members.find((x) => x.principal_type === "workspace")?.role ?? "viewer";
      next.push({ principal_type: "workspace", principal_id: wsId, role: kept });
    }
    m.setMembers.mutate(
      { albumId, members: next },
      {
        onSuccess: onClose,
        onError: (e) => toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error"),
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
          <ScrollView className="max-h-[420px]" showsVerticalScrollIndicator={false}>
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
                onValueChange={setEveryone}
                accessibilityLabel={t("album.label.everyoneInWorkspace", { workspace: workspaceName })}
                trackColor={{ true: tokens.primary, false: tokens.input }}
              />
            </View>
            <View className="mx-5 my-1 h-px bg-border" />
            {team.isLoading ? <ActivityIndicator className="py-4" /> : null}
            {team.isError ? (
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
            ) : team.isSuccess && people.length === 0 ? (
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
                  onPress={() => toggle(p.user_id, !on)}
                  className="min-h-[56px] flex-row items-center gap-3 px-5 py-2"
                >
                  <Avatar initials={p.name || p.email} color={tokens.muted} textColor={tokens.mutedForeground} size={40} radius={20} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{p.name || p.email}</Text>
                    {p.name ? <Text className="text-xs text-muted-foreground" numberOfLines={1}>{p.email}</Text> : null}
                  </View>
                  <Checkbox testID={`album-member-${p.user_id}`} checked={on} onChange={(v) => toggle(p.user_id, v)} accessibilityLabel={p.name || p.email} />
                </Pressable>
              );
            })}
          </ScrollView>
          <View className="px-5 pt-3">
            <Button testID="album-members-save" title={t("common.save")} onPress={save} loading={m.setMembers.isPending} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
