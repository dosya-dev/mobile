#!/usr/bin/env node
// Builds targets/_ui/Localizable.xcstrings, the String Catalog the iMessage
// app and the Share Extension compile (each links it as Localizable.xcstrings).
//
// Most extension strings already exist in the app (src/i18n/messages), and the
// extensions reuse those translations word for word so a button reads the same
// in both. Strings the app does not have live in targets/_ui/strings.new.json
// (English source -> locale -> text), translated with the dosya-translate skill.
//
//   node scripts/gen-extension-strings.mjs          write the catalog
//   node scripts/gen-extension-strings.mjs --check  exit 1 if it is stale
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const messagesDir = path.join(root, "src/i18n/messages");
const newStringsPath = path.join(root, "targets/_ui/strings.new.json");
const catalogPath = path.join(root, "targets/_ui/Localizable.xcstrings");

/** Extension source string -> app message key reused verbatim. */
export const REUSED = {
  "Back": "common.back",
  "Cancel": "common.cancel",
  "Change": "profile.action.change",
  "Clear search": "common.action.clearSearch",
  "Done": "common.done",
  "Expires": "common.label.expires",
  "In this folder": "files.heading.inThisFolder",
  "Never": "common.label.never",
  "Password (optional)": "sharing.label.passwordOptional",
  "Retry": "common.retry",
  "Save here": "common.action.saveHere",
  "Try again": "common.action.tryAgain",
  "Upload": "common.action.upload",
  "Search": "common.tooltip.search",
  "No results": "search.empty.noResults",
  "This folder is empty": "files.description.thisFolderIsEmpty",
  "dosya.dev is not answering. Check your connection and try again.":
    "common.error.dosyaDevIsNotAnsweringCheckYourConnectionAndTryAgain",
  "Password-protected": "archive.status.passwordProtected",
  "Free plan links last up to 7 days.": "sharing.label.freePlanLinksLastUpTo7Days",
  "Link settings": "shared-links.label.linkSettings",
  "24 hours": "common.label.24Hours",
  "7 days": "common.label.sevenDays",
  "30 days": "common.label.thirtyDays",
  "90 days": "common.label.ninetyDays",
  "Save to dosya.dev": "upload.heading.saveToDosyaDev",
  // The expiry choice that sends no expiry, so the workspace default applies.
  "Default": "common.label.default",
};

/** The brand: identical in every language. */
const UNTRANSLATED = ["dosya"];

/** ICU `{count, plural, one {# item} other {# items}}` -> {one: "%lld item", ...}. */
export function icuPlural(text) {
  const body = text.match(/^\{\s*\w+\s*,\s*plural\s*,(.*)\}$/s);
  if (!body) throw new Error(`not a plural: ${text}`);
  const out = {};
  const re = /(zero|one|two|few|many|other)\s*\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(body[1]))) out[m[1]] = m[2].replace(/#/g, "%lld");
  if (!out.other) throw new Error(`plural without other: ${text}`);
  return out;
}

const unit = (value) => ({ stringUnit: { state: "translated", value } });

export function buildCatalog() {
  const locales = fs
    .readdirSync(messagesDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
  const messages = Object.fromEntries(
    locales.map((l) => [l, JSON.parse(fs.readFileSync(path.join(messagesDir, `${l}.json`), "utf8"))]),
  );
  const fresh = JSON.parse(fs.readFileSync(newStringsPath, "utf8"));
  const strings = {};

  const put = (source, perLocale) => {
    const localizations = {};
    for (const l of locales) if (l !== "en") localizations[l] = perLocale(l);
    strings[source] = { localizations };
  };

  for (const [source, key] of Object.entries(REUSED)) {
    put(source, (l) => {
      const text = messages[l][key];
      if (typeof text !== "string") throw new Error(`${l} has no ${key}`);
      return unit(text);
    });
  }
  strings["%lld items"] = { localizations: {} };
  for (const l of locales) {
    const forms = icuPlural(messages[l]["common.label.item"]);
    const variations = { plural: Object.fromEntries(Object.entries(forms).map(([k, v]) => [k, unit(v)])) };
    strings["%lld items"].localizations[l] = { variations };
  }
  for (const [source, perLocale] of Object.entries(fresh)) {
    put(source, (l) => {
      if (typeof perLocale[l] !== "string") throw new Error(`strings.new.json: "${source}" has no ${l}`);
      return unit(perLocale[l]);
    });
  }
  for (const source of UNTRANSLATED) strings[source] = { shouldTranslate: false };

  const sorted = Object.fromEntries(Object.keys(strings).sort().map((k) => [k, strings[k]]));
  return JSON.stringify({ sourceLanguage: "en", strings: sorted, version: "1.0" }, null, 2) + "\n";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const next = buildCatalog();
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(catalogPath) ? fs.readFileSync(catalogPath, "utf8") : "";
    if (current !== next) {
      console.error("targets/_ui/Localizable.xcstrings is stale: run node scripts/gen-extension-strings.mjs");
      process.exit(1);
    }
  } else {
    fs.writeFileSync(catalogPath, next);
    console.log(`wrote ${path.relative(root, catalogPath)} (${Object.keys(JSON.parse(next).strings).length} strings)`);
  }
}
