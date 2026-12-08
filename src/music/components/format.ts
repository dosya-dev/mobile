import type { MessageKey } from "@/i18n/keys";

type T = (key: MessageKey, args?: Record<string, string | number>) => string;

/** "12 min" or "1 hr 5 min" from a duration in milliseconds. */
export function durationText(t: T, ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours > 0 ? t("music.label.durationHoursMinutes", { hours, minutes }) : t("music.label.durationMinutes", { minutes: total });
}

/** "12 songs · 45 min" for a playlist or album row. */
export function songsAndDuration(t: T, songs: number, ms: number): string {
  return t("music.label.songsAndDuration", { songs: t("music.label.countSongs", { count: songs }), duration: durationText(t, ms) });
}
