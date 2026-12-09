/**
 * The words on a Memories card, built on the phone from the card's parts: the
 * server sends numbers, places and dates, never sentences, so a language
 * switch re-titles every card. "N years ago" is an ICU plural from the
 * catalog (Hermes has no Intl.RelativeTimeFormat); month and day names come
 * from formatDateWith in the app language.
 *
 * Ported from apps/web/src/components/album/memories/memory-title.ts - keep the two in step.
 *
 * Dates are read in UTC: a memory day ("2023-12-09"), a month ("2026-11") and
 * a trip's `taken_at` bounds are calendar values, not instants in this zone.
 */
import type { T } from "@/i18n/translator";
import { formatDateRange, formatDateWith } from "@/lib/format-locale";
import type { MemoryCard } from "../api";

const UTC = { timeZone: "UTC" } as const;

/** "2026-11" or "2026-11-30" at UTC midnight; null when malformed. */
function utcDate(s: string): Date | null {
  const d = new Date(`${s.length === 7 ? `${s}-01` : s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const monthYear = (month: string): string => {
  const d = utcDate(month);
  return d ? formatDateWith(d, { month: "long", year: "numeric", ...UTC }) : month;
};

/** The card's title in the app language. */
export function memoryTitle(card: MemoryCard, t: T): string {
  const p = card.title_parts ?? {};
  const years = p.years_ago ?? card.years_ago ?? 0;
  const place = p.places?.[0];
  switch (card.kind) {
    case "on_this_day":
      return p.window === "week"
        ? t("album.memories.thisWeekYearsAgo", { count: years })
        : t("album.memories.yearsAgo", { count: years });
    case "trip_anniversary":
      return place ? t("album.memories.tripYearsAgo", { place, count: years }) : t("album.memories.yearsAgo", { count: years });
    case "recent_trip":
      return place ? t("album.memories.recentTrip", { place }) : t("album.memories.title");
    case "month_highlights":
      return t("album.memories.monthHighlights", { month: monthYear(p.month ?? card.key.slice("month:".length)) });
    default:
      return t("album.memories.title");
  }
}

/**
 * What a memory key stands for, as a date, for the settings lists and the
 * card's second line: a full date for a day (otd/otdw), the date span for a
 * trip, month and year for a month, month and day for a hidden day.
 */
export function memoryKeyLabel(key: string): string {
  const i = key.indexOf(":");
  const kind = key.slice(0, i);
  const rest = key.slice(i + 1);
  if (kind === "otd" || kind === "otdw") {
    const d = utcDate(rest);
    return d ? formatDateWith(d, { day: "numeric", month: "long", year: "numeric", ...UTC }) : rest;
  }
  if (kind === "month") return monthYear(rest);
  if (kind === "day") {
    // 2000 is a leap year, so a hidden 29 February still has a name.
    const d = utcDate(`2000-${rest}`);
    return d ? formatDateWith(d, { day: "numeric", month: "long", ...UTC }) : rest;
  }
  if (kind === "trip") {
    const m = /^(-?\d+)-(-?\d+)$/.exec(rest);
    if (!m) return rest;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const opts = { day: "numeric", month: "short", year: "numeric", ...UTC } as const;
    const x = formatDateWith(a, opts);
    return x === formatDateWith(b, opts) ? x : formatDateRange(a, b, opts);
  }
  return key;
}
