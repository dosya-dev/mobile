/**
 * Pure helpers for Album's Places tab and trip screen: titles, date ranges
 * and the trip grid's cells. Mirrors the web Places pages.
 */
import type { T } from "@/i18n/translator";
import { formatDateRange, localDigits } from "@/lib/format-locale";
import { libraryCells, type LibraryCell } from "@/library/LibraryBrowser";
import { UNNAMED_PLACE_KEY, type PlaceSection, type PlaceTrip } from "./api";

/**
 * A place's name in the current language: the server names photos with
 * neither a town nor a country "Unnamed place" in English under key
 * `unknown`; that one (or an empty name) shows our own translated label.
 */
export function placeLabel(place: { key?: string | null; name?: string | null; country?: string | null }, t: T): string {
  if (place.key === UNNAMED_PLACE_KEY) return t("album.label.unnamedPlace");
  const name = place.name?.trim() || place.country?.trim();
  return name || t("album.label.unnamedPlace");
}

/**
 * "Kaş · Kalkan +2": up to three places, then how many more. The title holds
 * names only, so the unnamed place is the name `places` gives key `unknown`.
 */
export function tripTitle(trip: Pick<PlaceTrip, "title_places" | "extra_places" | "places">, t: T): string {
  const serverUnnamed = trip.places.find((p) => p.key === UNNAMED_PLACE_KEY)?.name;
  const places = trip.title_places
    .map((n) => (serverUnnamed !== undefined && n === serverUnnamed ? placeLabel({ key: UNNAMED_PLACE_KEY }, t) : placeLabel({ name: n }, t)))
    .join(" · ");
  return trip.extra_places > 0 ? t("album.label.placesAndMore", { places, count: localDigits(trip.extra_places) }) : places;
}

const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", timeZone: "UTC" };
const DAY_YEAR: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };

/** A YYYY-MM-DD calendar day as the UTC midnight of that date, so formatting it in UTC never shifts the day. */
function calendarDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * "12–15 Jul 2025" (card) or "12–15 Jul" (section), in the current language's
 * own order. `fromDay`/`toDay` are the server's YYYY-MM-DD days in the
 * viewer's zone, read as calendar dates. One day prints once; a range across
 * a new year always shows the years.
 */
export function tripRange(fromDay: string, toDay: string, withYear: boolean): string {
  const sameYear = fromDay.slice(0, 4) === toDay.slice(0, 4);
  return formatDateRange(calendarDay(fromDay), calendarDay(toDay), withYear || !sameYear ? DAY_YEAR : DAY);
}

/** Cells for a trip's grid: the Library's month layout, with each place (name and dates) as the header. */
export function tripCells(sections: PlaceSection[], columns: number, t: T): { cells: LibraryCell[]; headers: number[] } {
  return libraryCells(
    sections.map((s) => ({ key: s.key, label: `${placeLabel(s, t)} · ${tripRange(s.from_day, s.to_day, false)}`, count: s.items.length, files: s.items })),
    columns,
  );
}
