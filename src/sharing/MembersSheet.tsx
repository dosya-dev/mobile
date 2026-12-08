import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Switch, TextInput, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Avatar } from "@/ui/Avatar";
import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/Button";
import { SheetHandle } from "@/ui/SheetHandle";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import { useT } from "@/lib/i18n";
import { getTeam } from "@/workspace/api";

export type ShareRole = "viewer" | "contributor" | "editor";
export interface ShareMember { principal_type: "user" | "workspace"; principal_id: string; role: ShareRole }

/**
 * Who can open something shared by its owner: "Everyone in <workspace>" plus
 * people picked from the workspace roster, each with a role. The caller owns
 * the wording that is about its content (title, footnote, the count line, the
 * role labels) and the write (`onSave`); the sheet only edits the principal list.
 */
export function MembersSheet({ visible, wsId, workspaceName, ownerId, members, roles, title, footnote, countLabel, onSave, onClose }: {
  visible: boolean;
  wsId: string;
  workspaceName: string;
  ownerId: string;
  members: ShareMember[];
  roles: { value: ShareRole; label: string }[];
  title: string;
  footnote?: string;
  /** The line under "Everyone in <workspace>": how many people can open it. */
  countLabel?: (count: number) => string;
  onSave: (members: ShareMember[]) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const pad = useSheetBottomPad();
  // Same key as the Team screen, so the two share one cache.
  const team = useQuery({ queryKey: ["team", wsId], enabled: visible, queryFn: () => getTeam(wsId) });
  const [everyone, setEveryone] = useState(false);
  const [picked, setPicked] = useState<Map<string, ShareRole>>(() => new Map());
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  // Start from what is stored each time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setEveryone(members.some((x) => x.principal_type === "workspace"));
    setPicked(new Map(members.filter((x) => x.principal_type === "user").map((x) => [x.principal_id, x.role])));
    setQuery("");
  }, [visible, members]);

  const roster = useMemo(() => (team.data?.members ?? []).filter((p) => p.user_id !== ownerId), [team.data, ownerId]);
  const byId = useMemo(() => new Map(roster.map((p) => [p.user_id, p])), [roster]);
  const defaultRole = roles[0]?.value ?? "viewer";
  const addRole = roles.find((r) => r.value === "contributor")?.value ?? defaultRole;
  const q = query.trim().toLowerCase();
  const matches = q ? roster.filter((p) => !picked.has(p.user_id) && `${p.name} ${p.email}`.toLowerCase().includes(q)) : [];
  // Stored people who left the workspace are not listed once the roster loaded.
  const withAccess = [...picked].filter(([id]) => !team.isSuccess || byId.has(id));
  const count = everyone ? (team.data?.members.length ?? 0) : withAccess.length + 1;

  const setRole = (id: string, role: ShareRole) => setPicked((prev) => new Map(prev).set(id, role));
  const remove = (id: string) => setPicked((prev) => { const n = new Map(prev); n.delete(id); return n; });

  const save = async () => {
    const next: ShareMember[] = withAccess.map(([id, role]) => ({ principal_type: "user", principal_id: id, role }));
    if (everyone) {
      const kept = members.find((x) => x.principal_type === "workspace")?.role ?? defaultRole;
      next.push({ principal_type: "workspace", principal_id: wsId, role: kept });
    }
    setSaving(true);
    try {
      await onSave(next);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrong"), "error");
    } finally {
      setSaving(false);
    }
  };

  const everyoneLabel = t("sharing.label.everyoneInWorkspace", { workspace: workspaceName });
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/40">
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityRole="button" accessibilityLabel={t("common.close")} testID="members-backdrop" />
        <View testID="members-sheet" className="rounded-t-[22px] bg-card" style={{ paddingBottom: pad }} accessibilityViewIsModal onAccessibilityEscape={onClose}>
          <SheetHandle onDismiss={onClose} className="px-5 pt-2.5">
            <Text className="pb-3 pt-1 text-lg text-foreground" style={{ fontFamily: fonts.bold }} accessibilityRole="header">{title}</Text>
          </SheetHandle>
          <View className="mx-5 mb-2 min-h-[44px] flex-row items-center gap-2 rounded-xl bg-muted px-3">
            <Icon name="search" size={18} color={tokens.mutedForeground} />
            <TextInput
              testID="members-search"
              value={query}
              onChangeText={setQuery}
              placeholder={t("sharing.placeholder.addPeople")}
              placeholderTextColor={tokens.mutedForeground}
              accessibilityLabel={t("sharing.placeholder.addPeople")}
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-[44px] flex-1 text-[15px] text-foreground"
            />
          </View>
          <ScrollView className="max-h-[400px]" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {matches.map((p) => (
              <Pressable
                key={p.user_id}
                testID={`members-add-${p.user_id}`}
                accessibilityRole="button"
                accessibilityLabel={t("sharing.accessibility.addPersonName", { name: p.name || p.email })}
                onPress={() => { setRole(p.user_id, addRole); setQuery(""); }}
                className="min-h-[52px] flex-row items-center gap-3 px-5 py-2"
              >
                <Avatar initials={p.name || p.email} color={tokens.muted} textColor={tokens.mutedForeground} size={36} radius={18} />
                <View className="min-w-0 flex-1">
                  <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{p.name || p.email}</Text>
                  {p.name ? <Text className="text-xs text-muted-foreground" numberOfLines={1}>{p.email}</Text> : null}
                </View>
                <Icon name="add" size={20} color={tokens.primary} />
              </Pressable>
            ))}
            <View className="min-h-[56px] flex-row items-center gap-3 px-5 py-2">
              <View className="h-10 w-10 items-center justify-center rounded-full bg-muted">
                <Icon name="people-outline" size={20} color={tokens.foreground} />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={2}>{everyoneLabel}</Text>
                {countLabel ? <Text testID="members-count" className="text-xs text-muted-foreground">{countLabel(count)}</Text> : null}
              </View>
              <Switch testID="members-everyone" value={everyone} onValueChange={setEveryone} accessibilityLabel={everyoneLabel} trackColor={{ true: tokens.primary, false: tokens.input }} />
            </View>
            <View className="mx-5 my-1 h-px bg-border" />
            {team.isLoading ? <ActivityIndicator className="py-4" /> : null}
            {withAccess.length > 0 ? (
              <Text className="px-5 pb-1 pt-2 text-xs uppercase text-muted-foreground" style={{ fontFamily: fonts.medium }} accessibilityRole="header">{t("sharing.label.peopleWithAccess")}</Text>
            ) : null}
            {withAccess.map(([id, role]) => {
              const p = byId.get(id);
              const name = p ? p.name || p.email : id;
              return (
                <View key={id} testID={`members-person-${id}`} className="px-5 py-2">
                  <View className="min-h-[44px] flex-row items-center gap-3">
                    <Avatar initials={name} color={tokens.muted} textColor={tokens.mutedForeground} size={36} radius={18} />
                    <Text className="min-w-0 flex-1 text-[15px] text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{name}</Text>
                    <Pressable testID={`members-remove-${id}`} accessibilityRole="button" accessibilityLabel={t("sharing.accessibility.removePersonName", { name })} onPress={() => remove(id)} hitSlop={4} className="h-11 w-11 items-center justify-center">
                      <Icon name="close" size={20} color={tokens.mutedForeground} />
                    </Pressable>
                  </View>
                  <View className="flex-row flex-wrap gap-2 ps-12" accessibilityRole="radiogroup">
                    {roles.map((r) => {
                      const on = r.value === role;
                      return (
                        <Pressable
                          key={r.value}
                          testID={`members-role-${id}-${r.value}`}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: on }}
                          accessibilityLabel={`${name}: ${r.label}`}
                          onPress={() => setRole(id, r.value)}
                          className={`min-h-[36px] justify-center rounded-full px-3 ${on ? "bg-primary" : "bg-muted"}`}
                        >
                          <Text className="text-[13px]" style={{ color: on ? tokens.primaryForeground : tokens.foreground, fontFamily: fonts.medium }}>{r.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              );
            })}
            {footnote ? <Text className="px-5 pb-1 pt-3 text-xs text-muted-foreground">{footnote}</Text> : null}
          </ScrollView>
          <View className="px-5 pt-3">
            <Button testID="members-save" title={t("common.done")} onPress={() => void save()} loading={saving} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
