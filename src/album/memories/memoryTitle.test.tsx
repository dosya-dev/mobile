import { Text } from "react-native";
import { renderInLocale } from "../../../test-utils/i18n-sweep";
import { __resetI18nForTests, t } from "@/lib/i18n";
import type { MemoryCard } from "../api";
import { memoryKeyLabel, memoryTitle } from "./memoryTitle";

const card = (over: Partial<MemoryCard>): MemoryCard => ({
  key: "otd:2023-12-09", kind: "on_this_day", title_parts: {}, from: 0, to: 0, count: 3, cover_file_id: "f1", ...over,
});

// Hermes has neither: the titles must not need them.
const intl = Intl as unknown as Record<string, unknown>;
const saved = { rtf: intl.RelativeTimeFormat, dn: intl.DisplayNames };
beforeEach(() => {
  delete intl.RelativeTimeFormat;
  delete intl.DisplayNames;
});
afterEach(() => {
  intl.RelativeTimeFormat = saved.rtf;
  intl.DisplayNames = saved.dn;
  __resetI18nForTests();
});

describe("memoryTitle (no Intl.RelativeTimeFormat)", () => {
  it("runs with RelativeTimeFormat deleted", () => {
    expect(intl.RelativeTimeFormat).toBeUndefined();
    expect(memoryTitle(card({ title_parts: { years_ago: 2, window: "day" } }), t)).toBe("2 years ago");
  });

  it("on this day: one and several years, day and week (en)", () => {
    expect(memoryTitle(card({ title_parts: { years_ago: 1, window: "day" } }), t)).toBe("1 year ago");
    expect(memoryTitle(card({ title_parts: { years_ago: 3, window: "day" } }), t)).toBe("3 years ago");
    expect(memoryTitle(card({ key: "otdw:2025-12-09", title_parts: { years_ago: 1, window: "week" } }), t)).toBe("This week, 1 year ago");
    expect(memoryTitle(card({ key: "otdw:2023-12-09", title_parts: { years_ago: 3, window: "week" } }), t)).toBe("This week, 3 years ago");
  });

  it("trips and month highlights (en)", () => {
    expect(memoryTitle(card({ key: "trip:1-2", kind: "trip_anniversary", title_parts: { years_ago: 2, places: ["Kaş", "Fethiye"] } }), t)).toBe("Kaş, 2 years ago");
    expect(memoryTitle(card({ key: "trip:1-2", kind: "recent_trip", title_parts: { places: ["Kaş"] } }), t)).toBe("Your trip to Kaş");
    expect(memoryTitle(card({ key: "month:2026-11", kind: "month_highlights", title_parts: { month: "2026-11" } }), t)).toMatch(/^Highlights of November 2026$/);
  });

  it("a trip with no place name still has a title", () => {
    expect(memoryTitle(card({ kind: "trip_anniversary", title_parts: { years_ago: 4, places: [] } }), t)).toBe("4 years ago");
    expect(memoryTitle(card({ kind: "recent_trip", title_parts: {} }), t)).toBe("Memories");
  });

  it("Turkish: the catalog's plural and Turkish month names", async () => {
    await renderInLocale(<Text>x</Text>, "tr");
    expect(memoryTitle(card({ title_parts: { years_ago: 3, window: "day" } }), t)).toBe("3 yıl önce");
    expect(memoryTitle(card({ kind: "trip_anniversary", title_parts: { years_ago: 2, places: ["Kaş"] } }), t)).toMatch(/Kaş.*2/);
    expect(memoryTitle(card({ key: "month:2026-11", kind: "month_highlights", title_parts: { month: "2026-11" } }), t)).toContain("Kasım 2026");
  });
});

describe("memoryKeyLabel", () => {
  it("a day memory is its full date, a month its month and year, a hidden day its month and day", async () => {
    await renderInLocale(<Text>x</Text>, "tr");
    expect(memoryKeyLabel("otd:2023-12-09")).toBe("9 Aralık 2023");
    expect(memoryKeyLabel("otdw:2023-12-09")).toBe("9 Aralık 2023");
    expect(memoryKeyLabel("month:2026-11")).toBe("Kasım 2026");
    expect(memoryKeyLabel("day:02-29")).toBe("29 Şubat");
  });

  it("a trip is the span of its two taken_at bounds", () => {
    // 2025-06-12 10:00 UTC to 2025-06-14 10:00 UTC
    const label = memoryKeyLabel("trip:1749722400-1749895200");
    expect(label).toMatch(/12/);
    expect(label).toMatch(/14/);
    expect(label).toMatch(/2025/);
  });
});
