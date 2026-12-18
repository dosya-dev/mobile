#!/usr/bin/env node
// Builds the extensions' String Catalogs:
//  - targets/_ui/Localizable.xcstrings, which the iMessage app and the Share
//    Extension compile (each links it as Localizable.xcstrings);
//  - targets/files-provider/Localizable.xcstrings, the Files extension's.
// Both carry the sentences of targets/_core (CORE), which all three compile.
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

/**
 * Extension source string -> app message key reused verbatim, or
 * [key, {arg: value}] when the app's sentence takes an argument the extension
 * fixes (the server's 8-character password floor).
 */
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
  // The app's own lock is closed: the same words as its Face ID prompt.
  "Unlock dosya.dev": "security.label.unlockDosyaDev",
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
  // The server's floor for a share link password (lib/share/create.ts).
  "Password must be at least 8 characters": ["common.error.passwordMustBeAtLeastMinCharacters", { min: "8" }],
};

/** targets/_core's errors (DosyaAPIFailure), in every extension's catalog. */
export const CORE = {
  "Open the dosya.dev app to sign in.": "native-files.error.openTheDosyaDevAppToSignIn",
  "dosya.dev is unreachable.": "native-files.error.dosyaDevIsUnreachable",
  "That file no longer exists.": "native-files.error.thatFileNoLongerExists",
};

/**
 * The Files extension's own sentences. All of them live in the app catalog
 * under native-files.*, which the Android document provider reads too
 * (scripts/gen-files-provider-strings.mjs), so both platforms say the same.
 */
export const FILES_PROVIDER = {
  "%@ is locked. Open it in the dosya.dev app.": ["native-files.error.nameIsLockedOpenItInTheDosyaDevApp", { name: "%@" }],
  "Choose a workspace. Items can't be added next to your workspaces.":
    "native-files.error.chooseAWorkspaceItemsCanTBeAddedNextToYourWorkspaces",
  "dosya.dev can't store packages or links. Compress it to a .zip first.":
    "native-files.error.dosyaDevCanTStorePackagesOrLinksCompressItToAZipFirst",
  "dosya.dev is locked. Open the dosya.dev app and unlock it.":
    "native-files.error.dosyaDevIsLockedOpenTheDosyaDevAppAndUnlockIt",
  "Folder names on dosya.dev can't contain / or \\.": "native-files.error.folderNamesOnDosyaDevCanTContainOr",
  "Moving between workspaces isn't supported yet. Copy the file instead.":
    "native-files.error.movingBetweenWorkspacesIsnTSupportedYetCopyTheFileInstead",
  "Moving between workspaces isn't supported yet. Copy the folder instead.":
    "native-files.error.movingBetweenWorkspacesIsnTSupportedYetCopyTheFolderInstead",
  "Workspaces can be deleted only in the dosya.dev app.": "native-files.error.workspacesCanBeDeletedOnlyInTheDosyaDevApp",
  "Workspaces can be renamed or removed only in the dosya.dev app.":
    "native-files.error.workspacesCanBeRenamedOrRemovedOnlyInTheDosyaDevApp",
};

/** Catalog path -> what it holds. */
export const CATALOGS = {
  "targets/_ui/Localizable.xcstrings": { reused: { ...REUSED, ...CORE }, browser: true },
  "targets/files-provider/Localizable.xcstrings": { reused: { ...CORE, ...FILES_PROVIDER }, browser: false },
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

/** The catalog at `rel` (a key of CATALOGS), as the JSON text to write. */
export function buildCatalog(rel = "targets/_ui/Localizable.xcstrings") {
  const { reused, browser } = CATALOGS[rel];
  const locales = fs
    .readdirSync(messagesDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
  const messages = Object.fromEntries(
    locales.map((l) => [l, JSON.parse(fs.readFileSync(path.join(messagesDir, `${l}.json`), "utf8"))]),
  );
  const fresh = browser ? JSON.parse(fs.readFileSync(newStringsPath, "utf8")) : {};
  const strings = {};

  const put = (source, perLocale) => {
    const localizations = {};
    for (const l of locales) if (l !== "en") localizations[l] = perLocale(l);
    strings[source] = { localizations };
  };

  for (const [source, ref] of Object.entries(reused)) {
    const [key, args] = Array.isArray(ref) ? ref : [ref, {}];
    put(source, (l) => {
      let text = messages[l][key];
      if (typeof text !== "string") throw new Error(`${l} has no ${key}`);
      for (const [name, value] of Object.entries(args)) text = text.replaceAll(`{${name}}`, value);
      return unit(text);
    });
  }
  if (browser) {
    strings["%lld items"] = { localizations: {} };
    for (const l of locales) {
      const forms = icuPlural(messages[l]["common.label.item"]);
      const variations = { plural: Object.fromEntries(Object.entries(forms).map(([k, v]) => [k, unit(v)])) };
      strings["%lld items"].localizations[l] = { variations };
    }
  }
  for (const [source, perLocale] of Object.entries(fresh)) {
    put(source, (l) => {
      if (typeof perLocale[l] !== "string") throw new Error(`strings.new.json: "${source}" has no ${l}`);
      return unit(perLocale[l]);
    });
  }
  if (browser) for (const source of UNTRANSLATED) strings[source] = { shouldTranslate: false };

  const sorted = Object.fromEntries(Object.keys(strings).sort().map((k) => [k, strings[k]]));
  return JSON.stringify({ sourceLanguage: "en", strings: sorted, version: "1.0" }, null, 2) + "\n";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  let stale = false;
  for (const rel of Object.keys(CATALOGS)) {
    const catalogPath = path.join(root, rel);
    const next = buildCatalog(rel);
    if (process.argv.includes("--check")) {
      const current = fs.existsSync(catalogPath) ? fs.readFileSync(catalogPath, "utf8") : "";
      if (current !== next) {
        console.error(`${rel} is stale: run node scripts/gen-extension-strings.mjs`);
        stale = true;
      }
    } else {
      fs.writeFileSync(catalogPath, next);
      console.log(`wrote ${rel} (${Object.keys(JSON.parse(next).strings).length} strings)`);
    }
  }
  if (stale) process.exit(1);
}
