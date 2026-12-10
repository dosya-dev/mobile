import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale } from "@/lib/i18n";
import { useAppearance } from "@/theme/themeStore";
import { getMe, get2faStatus, getSessions, getPasskeys, updateLanguage } from "./api";
import type { MeUser } from "./types";

export const ME_KEY = ["me"] as const;
export const TWO_FA_KEY = ["2fa-status"] as const;
export const SESSIONS_KEY = ["sessions"] as const;
export const PASSKEYS_KEY = ["passkeys"] as const;

export function usePasskeys() {
  return useQuery({ queryKey: PASSKEYS_KEY, queryFn: getPasskeys, staleTime: 30_000 });
}

export function useSessions() {
  return useQuery({ queryKey: SESSIONS_KEY, queryFn: getSessions, staleTime: 15_000 });
}

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: getMe, staleTime: 60_000 });
}

/**
 * Adopt the server's saved appearance once /api/me resolves, so the theme follows the
 * user across devices (same rule as web: server wins over the local cache). The local
 * cache still drives first paint, so this only corrects a mismatch.
 */
export function useAppearanceSync(): void {
  const { data } = useMe();
  const applyFromServer = useAppearance((s) => s.applyFromServer);
  const uiTheme = data?.ui_theme;
  const uiMode = data?.ui_mode;
  useEffect(() => {
    if (uiTheme || uiMode) void applyFromServer(uiTheme, uiMode);
  }, [uiTheme, uiMode, applyFromServer]);
}

/**
 * Tell the server which language the app shows, so notifications are written
 * in it. Sends the resolved language (a "Device language" preference sends
 * what the device resolved to) whenever it differs from the one /api/me
 * reported; a failed send is retried the next time either changes.
 */
export function useAccountLocaleSync(): void {
  const { data } = useMe();
  const { locale } = useLocale();
  const queryClient = useQueryClient();
  const userId = data?.id;
  const saved = data?.preferred_language;
  useEffect(() => {
    if (!userId || saved === locale) return;
    updateLanguage(locale)
      .then(() => {
        queryClient.setQueryData<MeUser>(ME_KEY, (me) => (me && me.id === userId ? { ...me, preferred_language: locale } : me));
      })
      .catch(() => {
        /* retried on the next change */
      });
  }, [userId, saved, locale, queryClient]);
}

export function use2faStatus() {
  return useQuery({ queryKey: TWO_FA_KEY, queryFn: get2faStatus, staleTime: 30_000 });
}
