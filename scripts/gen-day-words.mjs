#!/usr/bin/env node
// Writes src/album/dayWords.json: for every app language, "today" and "yesterday" as Node's full-ICU
// Intl.RelativeTimeFormat(lang, { numeric: "auto" }) renders day 0 and day -1. Hermes has no
// Intl.RelativeTimeFormat, so the album search parser reads these on the device.
// Deterministic: run `node scripts/gen-day-words.mjs`.
import { readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const langs = readdirSync(join(root, "src/i18n/messages")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
const table = {};
for (const lang of langs) {
  const rtf = new Intl.RelativeTimeFormat([lang], { numeric: "auto" });
  table[lang] = { today: rtf.format(0, "day"), yesterday: rtf.format(-1, "day") };
}
writeFileSync(join(root, "src/album/dayWords.json"), JSON.stringify(table, null, 2) + "\n");
console.log(`wrote day words for ${langs.length} languages`);
