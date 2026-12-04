import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { Text } from "@/ui/Text";
import { fonts } from "@/theme/fonts";
import { toast } from "@/ui/toast";
import { useT } from "@/lib/i18n";
import { richText } from "@/lib/rich-text";
import { blockPerson, type BlockTarget } from "./api";

export interface BlockRequest {
  target: BlockTarget;
  /** Who is being blocked, as the screen showed them; null when it did not know. */
  name: string | null;
  /** Refetch whatever list the person showed up in. */
  onBlocked?: () => void;
}

/**
 * "Block this person", always behind the house confirm: "Are you sure?" and a
 * statement of what blocking does. The screen renders `dialog` once and calls
 * `ask` from its menu.
 */
export function useBlockPerson(): { ask: (req: BlockRequest) => void; dialog: ReactNode } {
  const t = useT();
  const [pending, setPending] = useState<BlockRequest | null>(null);

  const confirm = async () => {
    const req = pending;
    setPending(null);
    if (!req) return;
    try {
      await blockPerson(req.target);
      toast(t("moderation.status.blocked"));
      req.onBlocked?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("common.error.somethingWentWrongTryAgain"), "error");
    }
  };

  const message = pending
    ? pending.name
      ? richText(t("moderation.description.youAreBlockingName"), {
          name: <Text style={{ fontFamily: fonts.bold }}>{pending.name}</Text>,
        })
      : t("moderation.description.youAreBlockingThisPerson")
    : undefined;

  const dialog = (
    <ConfirmDialog
      visible={!!pending}
      title={t("common.heading.areYouSure")}
      message={message}
      confirmLabel={t("moderation.action.block")}
      destructive
      onCancel={() => setPending(null)}
      onConfirm={() => void confirm()}
    />
  );

  return { ask: setPending, dialog };
}
