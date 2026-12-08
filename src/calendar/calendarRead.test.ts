import { t } from "@/lib/i18n";
import { parseIcal } from "@/lib/ical.generated";
import { MAX_INLINE_TEXT_BYTES } from "@/viewer/useFilePreview";
import { describeRule, ICS_INLINE_BYTES, isCalendarFile, MAX_CALENDAR_OCCURRENCES, readCalendar } from "./calendarRead";

const ics = (...lines: string[]) => ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n");

describe("isCalendarFile", () => {
  it("knows a calendar by its extension or its mime", () => {
    expect(isCalendarFile("application/octet-stream", ".ics")).toBe(true);
    expect(isCalendarFile("application/octet-stream", "ICAL")).toBe(true);
    expect(isCalendarFile("application/octet-stream", ".icalendar")).toBe(true);
    expect(isCalendarFile("text/calendar", null)).toBe(true);
    expect(isCalendarFile("text/plain", ".txt")).toBe(false);
  });
});

describe("readCalendar", () => {
  it("returns the events and their occurrences", () => {
    const r = readCalendar(ics("BEGIN:VEVENT", "UID:a", "SUMMARY:Dentist", "DTSTART;VALUE=DATE:20990107", "END:VEVENT"));
    expect(r?.cal.events).toHaveLength(1);
    expect(r?.occ[0].event.summary).toBe("Dentist");
  });

  it("returns null for text with no events, so the text stage keeps it", () => {
    expect(readCalendar("just some text")).toBeNull();
    expect(readCalendar(ics("BEGIN:VTODO", "UID:x", "SUMMARY:Task", "END:VTODO"))).toBeNull();
  });

  it("knows the inline text preview cap", () => {
    expect(ICS_INLINE_BYTES).toBe(MAX_INLINE_TEXT_BYTES);
  });

  // Strix F09 (CWE-407): a 246-byte calendar held the JS thread for ~10 s.
  const timed = (fn: () => unknown) => { const t0 = Date.now(); fn(); return Date.now() - t0; };
  const dead = (byday: string) => [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//dosya//calendar viewer//EN",
    "BEGIN:VEVENT", "UID:dos@example.test", "SUMMARY:Quarterly review", "DTSTART:19000101T000000Z",
    `RRULE:FREQ=YEARLY;BYDAY=${byday};UNTIL=99991231T000000Z`, "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");

  it("reads the 246-byte PoC calendar in under 200 ms and still shows its event", () => {
    const text = dead("99MO,99MO,99MO");
    expect(text.length).toBeLessThan(300);
    let r: ReturnType<typeof readCalendar> = null;
    expect(timed(() => { r = readCalendar(text, Date.UTC(2026, 0, 5)); })).toBeLessThan(200);
    expect(r!.occ).toHaveLength(1);
  });

  it("reads the 837-byte, four-event variant in under 200 ms", () => {
    const ten = Array(10).fill("99MO").join(",");
    const one = ["BEGIN:VEVENT", "SUMMARY:Quarterly review", "DTSTART:19000101T000000Z", `RRULE:FREQ=YEARLY;BYDAY=${ten};UNTIL=99991231T000000Z`, "END:VEVENT"];
    const text = ics(...[0, 1, 2, 3].flatMap((i) => [one[0], `UID:e${i}`, ...one.slice(1)]));
    expect(timed(() => readCalendar(text, Date.UTC(2026, 0, 5)))).toBeLessThan(200);
  });

  it("caps how many occurrences a calendar expands into on the phone", () => {
    const events = Array.from({ length: 100 }, (_, i) => ["BEGIN:VEVENT", `UID:d${i}`, "SUMMARY:Daily", "DTSTART:20000101T090000Z", "RRULE:FREQ=DAILY", "END:VEVENT"]).flat();
    const r = readCalendar(ics(...events), Date.UTC(2026, 0, 5));
    expect(r!.occ.length).toBeLessThanOrEqual(MAX_CALENDAR_OCCURRENCES);
  });

  it("still expands an ordinary repeating event fully", () => {
    const r = readCalendar(ics("BEGIN:VEVENT", "UID:w", "SUMMARY:Standup", "DTSTART:20260105T090000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6", "END:VEVENT"));
    expect(r!.occ.map((o) => new Date(o.start).toISOString().slice(0, 10))).toEqual([
      "2026-01-05", "2026-01-07", "2026-01-12", "2026-01-14", "2026-01-19", "2026-01-21",
    ]);
  });
});

describe("describeRule", () => {
  const rule = (rrule: string) => {
    const cal = parseIcal(ics("BEGIN:VEVENT", "UID:x", "SUMMARY:x", "DTSTART:20261102T090000Z", `RRULE:${rrule}`, "END:VEVENT"));
    const ev = cal.events[0];
    return describeRule(ev.rule!, ev.start, t);
  };
  it("says common repeats in words, as the web does", () => {
    expect(rule("FREQ=DAILY;INTERVAL=2")).toBe("Every 2 days");
    expect(rule("FREQ=WEEKLY;BYDAY=MO,TH")).toBe("Every week on Monday and Thursday");
    expect(rule("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=10")).toBe("Every weekday, 10 times");
    expect(rule("FREQ=MONTHLY;BYDAY=2TU")).toBe("Every month on the second Tuesday");
    expect(rule("FREQ=MONTHLY;BYDAY=-1FR")).toBe("Every month on the last Friday");
    expect(rule("FREQ=MONTHLY;BYMONTHDAY=-1")).toBe("Every month on the last day");
    expect(rule("FREQ=YEARLY")).toBe("Every year on November 2");
    expect(rule("FREQ=HOURLY")).toBe("Repeats");
    expect(rule("FREQ=DAILY;UNTIL=20261218T235959Z")).toBe("Every day, until December 18, 2026");
  });

  it("joins weekdays with commas where the engine has no Intl.ListFormat (Hermes)", () => {
    const intl = Intl as unknown as { ListFormat?: unknown };
    const saved = intl.ListFormat;
    try {
      delete intl.ListFormat;
      expect(rule("FREQ=WEEKLY;BYDAY=MO,TH")).toBe("Every week on Monday, Thursday");
    } finally {
      intl.ListFormat = saved;
    }
  });
});
