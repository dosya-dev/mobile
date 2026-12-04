import { useRef } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, View } from "react-native";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/i18n/keys";
import { formatDate } from "@/lib/format-locale";
import { Button } from "@/ui/Button";
import { SettingsRow } from "@/ui/SettingsRow";
import { SheetHandle } from "@/ui/SheetHandle";
import { Text } from "@/ui/Text";
import { useAfterDismiss } from "@/ui/afterDismiss";
import { useSheetBottomPad } from "@/ui/sheetInsets";
import type { BillingSummary, Eligibility } from "./api";
import { useBillingSummary } from "./hooks";
import { productToPlan, storeDisplayName } from "./paywallModel";

/**
 * Settings for an account that cannot buy in this store because its plan is
 * paid somewhere else (the web, a family plan, the other store). Store rules:
 * every line here states where the plan is billed and nothing more. No link,
 * no web address and no "change it in a browser", which App Review and Play
 * read as steering to another way to pay.
 */
export type BlockedReason = Exclude<Eligibility["reason"], "ok">;

const THIS_STORE = Platform.OS === "android" ? "Google Play" : "App Store";
const OTHER_STORE = Platform.OS === "android" ? "App Store" : "Google Play";

const ROW_LINE: Record<BlockedReason, MessageKey> = {
  web_subscription: "upgrade.description.billedOnTheWebNotThroughStore",
  family_payer: "upgrade.description.familyPlanBilledOnTheWebNotThroughStore",
  family_member: "upgrade.description.includedInAFamilyPlan",
  store_other_platform: "upgrade.description.billedThroughStore",
};

const SHEET_LINE: Record<BlockedReason, MessageKey> = {
  web_subscription: "upgrade.description.thisPlanIsBilledOnTheWebSoItCantBeChangedInTheApp",
  family_payer: "upgrade.description.yourFamilyPlanIsBilledOnTheWebSoItCantBeChangedInTheApp",
  family_member: "upgrade.description.yourStorageComesFromAFamilyPlanThePersonWhoPaysManagesIt",
  store_other_platform: "upgrade.description.thisPlanWasBoughtThroughStoreSoItIsManagedThere",
};

/** The store name a line names: this store for "not through", the other one for "through". */
function storeFor(reason: BlockedReason): string {
  return reason === "store_other_platform" ? OTHER_STORE : THIS_STORE;
}

export function PlanBilledElsewhereRow(props: { reason: BlockedReason; planName?: string; border?: boolean; onPress: () => void }) {
  const t = useT();
  return (
    <SettingsRow
      icon="card-outline"
      label={t("upgrade.label.yourPlan")}
      description={t(ROW_LINE[props.reason], { store: storeFor(props.reason) })}
      value={props.planName}
      border={props.border}
      testID="settings-plan-elsewhere"
      onPress={props.onPress}
    />
  );
}

type DetailRow = { key: string; label: string; value: string };

/** The facts the sheet lists, from /api/billing/status. Pure, for tests. */
export function planDetailRows(
  reason: BlockedReason,
  s: BillingSummary,
  t: (key: MessageKey, values?: Record<string, string>) => string,
): DetailRow[] {
  const rows: DetailRow[] = [];
  if (reason === "store_other_platform" && s.store) {
    rows.push({ key: "billed", label: t("upgrade.label.billed"), value: storeDisplayName(s.store.provider) });
    const interval = productToPlan(s.store.product_id)?.interval;
    if (interval) rows.push({ key: "period", label: t("upgrade.label.billingPeriod"), value: t(interval === "year" ? "upgrade.status.yearly" : "upgrade.status.monthly") });
    if (s.store.expires_at) {
      rows.push({
        key: "end",
        label: t(s.store.will_renew ? "upgrade.label.renews" : "upgrade.label.ends"),
        value: formatDate(s.store.expires_at, "medium"),
      });
    }
  } else if (reason === "family_member") {
    rows.push({ key: "billed", label: t("upgrade.label.billed"), value: t("upgrade.status.familyPlan") });
  } else {
    rows.push({ key: "billed", label: t("upgrade.label.billed"), value: t("upgrade.status.onTheWeb") });
    const sub = s.subscription;
    if (sub?.has_subscription) {
      rows.push({ key: "period", label: t("upgrade.label.billingPeriod"), value: t(s.interval === "year" ? "upgrade.status.yearly" : "upgrade.status.monthly") });
      if (sub.current_period_end) {
        rows.push({
          key: "end",
          label: t(sub.cancel_at_period_end ? "upgrade.label.ends" : "upgrade.label.renews"),
          value: formatDate(sub.current_period_end, "medium"),
        });
      }
    }
  }
  if (s.usage?.limit_label) {
    rows.push({
      key: "usage",
      label: t("upgrade.label.storageUsed"),
      value: t("upgrade.label.usedOfTotal", { used: s.usage.used_label, total: s.usage.limit_label }),
    });
  }
  return rows;
}

/**
 * The detail sheet behind the row. The summary is fetched only while the
 * sheet is open: /api/billing/status also reads Stripe, too slow for every
 * Settings visit.
 */
export function PlanDetailSheet(props: {
  reason: BlockedReason | null;
  planName?: string;
  onClose: () => void;
  onContact: () => void;
}) {
  const t = useT();
  const pad = useSheetBottomPad();
  const after = useAfterDismiss();
  // Keep drawing the last reason while the sheet slides away.
  const last = useRef<BlockedReason>("web_subscription");
  if (props.reason) last.current = props.reason;
  const reason = last.current;
  const visible = props.reason != null;
  const summary = useBillingSummary(visible);
  const data = summary.data;
  const name = data?.plan?.name ?? props.planName ?? "";
  const size = data?.plan?.storage_label;
  // Support chat is a pushed screen, which iOS will not show over a sheet
  // still on screen. See afterDismiss.ts.
  const contact = () => {
    props.onClose();
    after.queue(props.onContact);
  };

  let details;
  if (summary.isError) {
    details = <Text className="text-sm text-muted-foreground">{t("common.error.somethingWentWrongTryAgain")}</Text>;
  } else if (!data) {
    details = <ActivityIndicator testID="plan-sheet-loading" />;
  } else {
    const rows = planDetailRows(reason, data, t);
    details = (
      <View className="overflow-hidden rounded-lg border border-border">
        {rows.map((r, i) => (
          <View key={r.key} testID={`plan-sheet-${r.key}`} className={"flex-row justify-between gap-3 px-3.5 py-3" + (i < rows.length - 1 ? " border-b border-border" : "")}>
            <Text className="text-base text-muted-foreground">{r.label}</Text>
            <Text className="shrink text-right text-base text-foreground">{r.value}</Text>
          </View>
        ))}
      </View>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={props.onClose} onDismiss={after.onDismiss}>
      <View className="flex-1 justify-end bg-black/40">
        {/* A sibling behind the panel, not its parent, so screen readers still reach the buttons. */}
        <Pressable className="absolute inset-0" onPress={props.onClose} accessibilityRole="button" accessibilityLabel={t("common.close")} />
        <View testID="plan-sheet" className="rounded-t-2xl bg-card" style={{ paddingBottom: pad }} onAccessibilityEscape={props.onClose}>
          <SheetHandle onDismiss={props.onClose} />
          <View className="px-5 pt-4">
            <Text className="text-sm text-muted-foreground">{t("upgrade.label.yourPlan")}</Text>
            <View className="mb-5 mt-1 flex-row items-baseline gap-2">
              <Text className="text-3xl font-bold text-foreground">{name}</Text>
              {size ? <Text className="text-base text-muted-foreground">{size}</Text> : null}
            </View>
            {details}
            <Text className="mt-4 text-sm text-muted-foreground">{t(SHEET_LINE[reason], { store: storeFor(reason) })}</Text>
            <View className="mt-6 gap-2">
              <Button testID="plan-sheet-done" title={t("common.done")} onPress={props.onClose} />
              <Button testID="plan-sheet-contact" variant="ghost" title={t("upgrade.action.contactUs")} onPress={contact} />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}
