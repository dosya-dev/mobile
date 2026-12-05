import { TOKENS_LIGHT, TOKENS_DARK, THEME_IDS, THEME_META, THEME_TOKENS, THEME_VARS } from "./tokens";

const HEX = /^#[0-9a-f]{6}$/i;

describe("theme tokens", () => {
  it("light and dark expose the same token names", () => {
    expect(Object.keys(TOKENS_LIGHT).sort()).toEqual(Object.keys(TOKENS_DARK).sort());
  });
  it("every value is a 6-digit hex color", () => {
    for (const v of [...Object.values(TOKENS_LIGHT), ...Object.values(TOKENS_DARK)]) {
      expect(v).toMatch(HEX);
    }
  });
  it("light background is brighter than dark background", () => {
    const lum = (h: string) => parseInt(h.slice(1, 3), 16) + parseInt(h.slice(3, 5), 16) + parseInt(h.slice(5, 7), 16);
    expect(lum(TOKENS_LIGHT.background)).toBeGreaterThan(lum(TOKENS_DARK.background));
  });
  it("primary differs from background in both schemes", () => {
    expect(TOKENS_LIGHT.primary).not.toBe(TOKENS_LIGHT.background);
    expect(TOKENS_DARK.primary).not.toBe(TOKENS_DARK.background);
  });
});

// tokens.ts is generated from apps/web/src/index.css - these guard the generator's
// trickier behaviour rather than restating its output.
describe("generated multi-theme tokens", () => {
  it("generates all 8 web themes", () => {
    expect(THEME_IDS).toEqual(["default", "mono", "claude", "amber", "ocean", "bubblegum", "vercel", "neo-brutal"]);
    expect(THEME_META).toHaveLength(8);
  });

  it("gives every theme a complete light and dark token set", () => {
    const expected = Object.keys(TOKENS_LIGHT).sort();
    for (const id of THEME_IDS) {
      expect(Object.keys(THEME_TOKENS[id].light).sort()).toEqual(expected);
      expect(Object.keys(THEME_TOKENS[id].dark).sort()).toEqual(expected);
    }
  });

  it("resolves tokens a theme omits via the CSS cascade", () => {
    // ocean's block doesn't declare --destructive; it must inherit :root's.
    expect(THEME_TOKENS.ocean.light.destructive).toBe(THEME_TOKENS.default.light.destructive);
  });

  it("actually differentiates the themes", () => {
    const primaries = new Set(THEME_IDS.map((id) => THEME_TOKENS[id].light.primary));
    expect(primaries.size).toBeGreaterThan(4);
    expect(THEME_TOKENS.ocean.light.primary).not.toBe(THEME_TOKENS.default.light.primary);
  });

  it("light and dark differ within every theme", () => {
    for (const id of THEME_IDS) {
      expect(THEME_TOKENS[id].light.background).not.toBe(THEME_TOKENS[id].dark.background);
    }
  });

  it("keeps the back-compat default exports pointing at the default theme", () => {
    expect(TOKENS_LIGHT).toBe(THEME_TOKENS.default.light);
    expect(TOKENS_DARK).toBe(THEME_TOKENS.default.dark);
  });

  it("emits vars as RGB channel triples matching global.css", () => {
    const v = THEME_VARS.default.dark["--bg"];
    expect(v).toMatch(/^\d{1,3} \d{1,3} \d{1,3}$/);
    // global.css is emitted by the same generator from the same values, so this pins
    // the shared default: #131313, the dark ground from packages/brand. If the brand
    // package moves it, this fails and both files get regenerated together.
    expect(v).toBe("19 19 19");
  });
});

// WCAG 2.2 AA over every generated theme x scheme. Text needs 4.5:1; a component
// boundary (a field edge, a checked checkbox fill, a focus ring) needs 3:1. The
// values come from apps/web/src/index.css, so a failure here means fix the token
// there and regenerate, not loosen the floor.
describe("generated token contrast", () => {
  const channel = (h: string, i: number) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (h: string) => 0.2126 * channel(h, 1) + 0.7152 * channel(h, 3) + 0.0722 * channel(h, 5);
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it("measures known pairs correctly", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  type Pair = [label: string, fg: keyof typeof TOKENS_LIGHT, bg: keyof typeof TOKENS_LIGHT, min: number];
  const PAIRS: Pair[] = [
    ["body text", "foreground", "background", 4.5],
    ["card text", "cardForeground", "card", 4.5],
    ["secondary text on the page", "mutedForeground", "background", 4.5],
    ["secondary text on a card", "mutedForeground", "card", 4.5],
    ["secondary text on a muted well", "mutedForeground", "muted", 4.5],
    ["primary button label", "primaryForeground", "primary", 4.5],
    ["primary as a fill beside a card (checked checkbox)", "primary", "card", 3],
    ["primary as text on a card", "primaryText", "card", 4.5],
    ["primary as text on the page", "primaryText", "background", 4.5],
    ["primary as text on a muted well", "primaryText", "muted", 4.5],
    ["green text on the page", "brandText", "background", 4.5],
    ["green text on a card", "brandText", "card", 4.5],
    ["green button label", "brandForeground", "brand", 4.5],
    ["green dot / icon / fill beside a card", "brandText", "card", 3],
    // Calendar RSVP dots (calendar/CalendarView.tsx RSVP_DOT) sit on a card-coloured ring.
    ["tentative (maybe) dot beside a card", "warning", "card", 3],
    ["declined dot beside a card", "destructive", "card", 3],
    ["no-reply dot beside a card", "mutedForeground", "card", 3],
    ["field edge on a card", "inputBorder", "card", 3],
    ["field edge on the page", "inputBorder", "background", 3],
    ["focus ring on a card", "ring", "card", 3],
  ];

  for (const id of THEME_IDS) {
    for (const scheme of ["light", "dark"] as const) {
      it(`${id} ${scheme} clears AA for every pair`, () => {
        const t = THEME_TOKENS[id][scheme];
        for (const [label, fg, bg, min] of PAIRS) {
          expect({ pair: `${id} ${scheme}: ${label} (${t[fg]} on ${t[bg]})`, ratio: contrast(t[fg], t[bg]) >= min }).toEqual({
            pair: `${id} ${scheme}: ${label} (${t[fg]} on ${t[bg]})`,
            ratio: true,
          });
        }
      });
    }
  }

  it("points the text-primary utility at primary-text, and bg-primary at the fill", () => {
    // Amber light's gold fill is 3:1 (enough for a fill, not for text), so every
    // text-primary call site reads the darker primary-text instead.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const config = require("../../tailwind.config.js");
    expect(config.theme.extend.textColor.primary).toBe("rgb(var(--primary-text) / <alpha-value>)");
    expect(config.theme.extend.colors.primary).toBe("rgb(var(--primary) / <alpha-value>)");
  });
});
