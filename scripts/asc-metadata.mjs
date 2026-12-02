#!/usr/bin/env node
// App Store listing metadata for the iOS app, kept in store/ios/metadata.json.
//
//   node scripts/asc-metadata.mjs pull   [--out <file>]       current listing -> JSON
//   node scripts/asc-metadata.mjs check                       lengths and repeats, no network
//   node scripts/asc-metadata.mjs apply  --version 1.2.1 [--create] [--dry-run]
//
// `apply` writes name, subtitle, keywords, promotional text and the marketing
// URL to the version named, and to nothing else. With --create it first makes
// that version; Apple refuses while another version is in review. It NEVER
// submits anything for review and never touches screenshots.
//
// Auth: an App Store Connect API key (App Manager). The .p8 stays outside the
// repo:
//   ASC_KEY_PATH   default ~/Downloads/AuthKey_<ASC_KEY_ID>.p8
//   ASC_KEY_ID     default V49C8S96X2
//   ASC_ISSUER_ID  default fd7eb4a7-c826-49c9-86cb-addcb3821771
import { Buffer } from "node:buffer";
import { createSign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ID = "6796702157";
const HERE = dirname(fileURLToPath(import.meta.url));
const METADATA = join(HERE, "..", "store", "ios", "metadata.json");
const LIMITS = { name: 30, subtitle: 30, keywords: 100, promotionalText: 170 };

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

function token() {
  const keyId = process.env.ASC_KEY_ID ?? "V49C8S96X2";
  const issuer = process.env.ASC_ISSUER_ID ?? "fd7eb4a7-c826-49c9-86cb-addcb3821771";
  const keyPath = process.env.ASC_KEY_PATH ?? join(homedir(), "Downloads", `AuthKey_${keyId}.p8`);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: "ES256", kid: keyId, typ: "JWT" })}.${b64({ iss: issuer, iat: now, exp: now + 900, aud: "appstoreconnect-v1" })}`;
  const sig = createSign("SHA256").update(head).sign({ key: readFileSync(keyPath, "utf8"), dsaEncoding: "ieee-p1363" });
  return `${head}.${sig.toString("base64url")}`;
}

let jwt;
async function api(method, path, body) {
  jwt ??= token();
  const res = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}

const stateOf = (a) => a.appVersionState ?? a.appStoreState ?? a.state;

async function versions() {
  const j = await api("GET", `apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&limit=20`);
  return j.data.map((d) => ({ id: d.id, version: d.attributes.versionString, state: stateOf(d.attributes) }));
}

async function versionLocalizations(versionId) {
  const j = await api("GET", `appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=200`);
  return j.data.map((d) => ({ id: d.id, ...d.attributes }));
}

/** The app info that goes with a version: the editable one when the version is not live, else the live one. */
async function appInfoLocalizations(wantLive) {
  const j = await api("GET", `apps/${APP_ID}/appInfos?include=appInfoLocalizations&limit[appInfoLocalizations]=50`);
  const live = (d) => stateOf(d.attributes) === "READY_FOR_SALE" || d.attributes.state === "READY_FOR_DISTRIBUTION";
  const info = j.data.find((d) => live(d) === wantLive) ?? j.data[0];
  const ids = new Set(info.relationships.appInfoLocalizations.data.map((x) => x.id));
  return {
    state: stateOf(info.attributes),
    locs: j.included.filter((i) => i.type === "appInfoLocalizations" && ids.has(i.id)).map((i) => ({ id: i.id, ...i.attributes })),
  };
}

function loadMetadata() {
  return JSON.parse(readFileSync(METADATA, "utf8"));
}

/** Words of a field, lowercased; CJK and Thai text is not split, so only exact repeats are caught there. */
const words = (s) => (s ?? "").toLowerCase().split(/[\s,.:;&·・、，。：/+-]+/u).filter(Boolean);

function check(meta) {
  let errors = 0;
  for (const [locale, m] of Object.entries(meta.locales)) {
    for (const [field, max] of Object.entries(LIMITS)) {
      const v = m[field];
      if (typeof v !== "string" || v.length === 0) {
        console.log(`ERROR ${locale}.${field}: missing`);
        errors++;
      } else if ([...v].length > max) {
        console.log(`ERROR ${locale}.${field}: ${[...v].length}/${max}`);
        errors++;
      }
    }
    if (/,\s|\s,/.test(m.keywords ?? "")) {
      console.log(`ERROR ${locale}.keywords: space next to a comma`);
      errors++;
    }
    const shown = new Set([...words(m.name), ...words(m.subtitle)]);
    const kw = (m.keywords ?? "").toLowerCase().split(",");
    const repeats = kw.filter((k) => shown.has(k));
    const dupes = kw.filter((k, i) => kw.indexOf(k) !== i);
    if (repeats.length) console.log(`warn  ${locale}.keywords repeats the name or subtitle: ${repeats.join(", ")}`);
    if (dupes.length) console.log(`warn  ${locale}.keywords has duplicates: ${dupes.join(", ")}`);
    const used = [...(m.keywords ?? "")].length;
    if (used < 85) console.log(`warn  ${locale}.keywords uses ${used}/100`);
  }
  return errors;
}

async function pull() {
  const all = await versions();
  const target = opt("version") ? all.find((v) => v.version === opt("version")) : all[0];
  if (!target) throw new Error(`no such version; have ${all.map((v) => v.version).join(", ")}`);
  const live = target.state === "READY_FOR_SALE";
  const info = await appInfoLocalizations(live);
  const locs = await versionLocalizations(target.id);
  const out = { version: target.version, state: target.state, locales: {} };
  for (const l of locs.sort((a, b) => a.locale.localeCompare(b.locale))) {
    const i = info.locs.find((x) => x.locale === l.locale) ?? {};
    out.locales[l.locale] = {
      name: i.name ?? null,
      subtitle: i.subtitle ?? null,
      keywords: l.keywords ?? null,
      promotionalText: l.promotionalText ?? null,
      marketingUrl: l.marketingUrl ?? null,
      supportUrl: l.supportUrl ?? null,
      description: l.description ?? null,
      whatsNew: l.whatsNew ?? null,
    };
  }
  const file = opt("out") ?? join(HERE, "..", "store", "ios", "current.json");
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`${target.version} (${target.state}): ${locs.length} locales -> ${file}`);
}

async function apply() {
  const want = opt("version");
  if (!want) throw new Error("--version is required");
  const dry = flag("dry-run");
  const meta = loadMetadata();
  if (check(meta) > 0) throw new Error("metadata.json has errors; nothing was sent");

  let target = (await versions()).find((v) => v.version === want);
  if (!target) {
    if (!flag("create")) throw new Error(`version ${want} does not exist; pass --create to make it`);
    if (dry) {
      console.log(`dry run: would create version ${want}`);
      return;
    }
    const made = await api("POST", "appStoreVersions", {
      data: {
        type: "appStoreVersions",
        attributes: { platform: "IOS", versionString: want, releaseType: "MANUAL" },
        relationships: { app: { data: { type: "apps", id: APP_ID } } },
      },
    });
    target = { id: made.data.id, version: want, state: stateOf(made.data.attributes) };
    console.log(`created ${want} (${target.state})`);
  }
  if (target.state !== "PREPARE_FOR_SUBMISSION") {
    throw new Error(`${want} is ${target.state}; this only writes to a version in PREPARE_FOR_SUBMISSION`);
  }

  const info = await appInfoLocalizations(false);
  const locs = await versionLocalizations(target.id);
  for (const [locale, m] of Object.entries(meta.locales)) {
    const v = locs.find((x) => x.locale === locale);
    const i = info.locs.find((x) => x.locale === locale);
    if (!v || !i) {
      console.log(`skip ${locale}: not a locale of ${want}`);
      continue;
    }
    const versionAttrs = { keywords: m.keywords, promotionalText: m.promotionalText, marketingUrl: meta.marketingUrl };
    const infoAttrs = { name: m.name, subtitle: m.subtitle };
    if (dry) {
      console.log(`dry run ${locale}: ${JSON.stringify({ ...infoAttrs, ...versionAttrs })}`);
      continue;
    }
    await api("PATCH", `appStoreVersionLocalizations/${v.id}`, {
      data: { type: "appStoreVersionLocalizations", id: v.id, attributes: versionAttrs },
    });
    if (i.name !== m.name || i.subtitle !== m.subtitle) {
      await api("PATCH", `appInfoLocalizations/${i.id}`, {
        data: { type: "appInfoLocalizations", id: i.id, attributes: infoAttrs },
      });
    }
    console.log(`ok   ${locale}`);
  }
  console.log(dry ? "dry run finished; nothing was sent" : `${want} updated. Nothing was submitted for review.`);
}

try {
  if (cmd === "pull") await pull();
  else if (cmd === "check") process.exitCode = check(loadMetadata()) > 0 ? 1 : 0;
  else if (cmd === "apply") await apply();
  else {
    console.log("usage: asc-metadata.mjs pull [--version x.y.z] [--out file] | check | apply --version x.y.z [--create] [--dry-run]");
    process.exitCode = 2;
  }
} catch (err) {
  console.error(String(err.message ?? err));
  process.exitCode = 1;
}
