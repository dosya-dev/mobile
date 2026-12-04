import { useState } from "react";
import { ActivityIndicator, FlatList, Pressable, View } from "react-native";
import { Stack } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Text } from "@/ui/Text";
import { Screen } from "@/ui/Screen";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { toast } from "@/ui/toast";
import { useT } from "@/lib/i18n";
import { richText } from "@/lib/rich-text";
import { fonts } from "@/theme/fonts";
import { BLOCKS_KEY, listBlocks, unblockPerson, type BlockedPerson } from "@/moderation/api";

function displayName(p: BlockedPerson): string {
  return p.name?.trim() || p.email || p.id;
}

/** Settings > Blocked people: everyone this account blocked, each with Unblock. */
export default function BlockedPeopleScreen() {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: BLOCKS_KEY, queryFn: listBlocks });
  const [pending, setPending] = useState<BlockedPerson | null>(null);
  const [busy, setBusy] = useState(false);

  const unblock = async () => {
    const person = pending;
    setPending(null);
    if (!person) return;
    setBusy(true);
    try {
      await unblockPerson(person.id);
      await qc.invalidateQueries({ queryKey: BLOCKS_KEY });
      toast(t("moderation.status.unblocked"));
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrongTryAgain"), "error");
    }
    setBusy(false);
  };

  const people = q.data ?? [];

  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t("moderation.heading.blockedPeople") }} />
      <Screen underNativeHeader title={t("moderation.heading.blockedPeople")}>
        <Text className="mb-3 text-xs text-muted-foreground" style={{ fontFamily: fonts.regular }}>
          {t("moderation.description.blockedPeopleExplainer")}
        </Text>
        {q.isLoading ? (
          <View testID="blocked-loading" className="flex-1 items-center justify-center"><ActivityIndicator /></View>
        ) : q.isError ? (
          <View className="flex-1 items-center justify-center">
            <Text className="mb-3 text-destructive" style={{ fontFamily: fonts.regular }}>
              {t("moderation.error.couldNotLoadBlockedPeople")}
            </Text>
            <Pressable accessibilityRole="button" testID="blocked-retry" onPress={() => void q.refetch()} hitSlop={8}>
              <Text className="text-primary" style={{ fontFamily: fonts.medium }}>{t("common.retry")}</Text>
            </Pressable>
          </View>
        ) : people.length === 0 ? (
          <Text testID="blocked-empty" className="mt-10 text-center text-muted-foreground">
            {t("moderation.empty.youHaventBlockedAnyone")}
          </Text>
        ) : (
          <View className="overflow-hidden rounded-lg border border-border bg-card">
            <FlatList
              data={people}
              keyExtractor={(p) => p.id}
              refreshing={q.isRefetching}
              onRefresh={() => void q.refetch()}
              renderItem={({ item, index }) => {
                const name = displayName(item);
                return (
                  <View
                    testID={`blocked-${item.id}`}
                    className={"flex-row items-center gap-3 px-4 py-3" + (index < people.length - 1 ? " border-b border-border" : "")}
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-sm text-foreground" numberOfLines={1} style={{ fontFamily: fonts.medium }}>
                        {name}
                      </Text>
                      {item.email && item.email !== name ? (
                        <Text className="text-xs text-muted-foreground" numberOfLines={1} style={{ fontFamily: fonts.regular }}>
                          {item.email}
                        </Text>
                      ) : null}
                    </View>
                    <Pressable
                      testID={`unblock-${item.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={t("moderation.action.unblockName", { name })}
                      hitSlop={8}
                      disabled={busy}
                      onPress={() => setPending(item)}
                      className="rounded-lg border border-border px-3 py-1.5"
                    >
                      <Text className="text-xs text-foreground" style={{ fontFamily: fonts.medium }}>
                        {t("moderation.action.unblock")}
                      </Text>
                    </Pressable>
                  </View>
                );
              }}
            />
          </View>
        )}

        <ConfirmDialog
          visible={!!pending}
          title={t("common.heading.areYouSure")}
          message={pending ? richText(t("moderation.description.youAreUnblockingName"), {
            name: <Text style={{ fontFamily: fonts.bold }}>{displayName(pending)}</Text>,
          }) : undefined}
          confirmLabel={t("moderation.action.unblock")}
          onConfirm={() => void unblock()}
          onCancel={() => setPending(null)}
        />
      </Screen>
    </>
  );
}
