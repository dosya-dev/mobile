import type { ReactNode } from "react";
import type { Href } from "expo-router";
import { Icon } from "@/ui/Icon";
import { BackupTabIcon } from "@/backup/ui/BackupTabIcon";
import { VaultTabIcon } from "@/vault/ui/VaultTabIcon";
import { useT } from "@/lib/i18n";

/** One bottom tab: its route in the tabs navigator, where it lives, and how it is drawn. */
export interface OrbitTab {
  /** Route name inside app/(tabs). */
  name: "(files)" | "vault" | "backup" | "settings";
  href: Href;
  title: string;
  icon: (props: { color: string; size: number }) => ReactNode;
}

/**
 * The four tabs, in bar order. One list for the tabs navigator (app/(tabs)/_layout)
 * and for the bar drawn over screens pushed outside it (RootTabBar), so the
 * two cannot drift apart.
 */
export function useOrbitTabs(): OrbitTab[] {
  const t = useT();
  return [
    { name: "(files)", href: "/(tabs)/(files)", title: t("common.label.files"), icon: ({ color, size }) => <Icon name="folder" color={color} size={size} /> },
    // The Vault's icon is a padlock that opens once the Vault is unlocked; it
    // reads that from a plain flag, never the Vault store, which would put the
    // e2ee bundle on the boot path.
    { name: "vault", href: "/(tabs)/vault", title: "Vault", icon: ({ color, size }) => <VaultTabIcon color={color} size={size} /> },
    { name: "backup", href: "/(tabs)/backup", title: t("common.label.backup"), icon: ({ color, size }) => <BackupTabIcon color={color} size={size} /> },
    { name: "settings", href: "/(tabs)/settings", title: t("common.label.settings"), icon: ({ color, size }) => <Icon name="settings" color={color} size={size} /> },
  ];
}
