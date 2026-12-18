import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

/**
 * The Android document provider (dosya.dev in the system file picker) reads its
 * words from res/values/strings.xml and its per-language copies, generated from
 * the app's own native-files.* translations by scripts/gen-files-provider-strings.mjs.
 * A literal English sentence in the Kotlin shows English in every language, so
 * this checks the code as well as the generated files.
 */
const ANDROID = path.join(__dirname, "android", "src", "main");
const RES = path.join(ANDROID, "res");
const KOTLIN = path.join(ANDROID, "java", "dev", "dosya", "filesprovider");
const SCRIPT = path.join(__dirname, "..", "..", "scripts", "gen-files-provider-strings.mjs");
const LOCALES = fs
  .readdirSync(path.join(__dirname, "..", "..", "src", "i18n", "messages"))
  .map((f) => f.replace(/\.json$/, ""));
const valuesDirs = () => fs.readdirSync(RES).filter((d) => d.startsWith("values"));
const names = (xml: string) => [...xml.matchAll(/<string name="(\w+)"/g)].map((m) => m[1]);

describe("Android files provider strings", () => {
  it("are generated from the app messages", () => {
    expect(() => execFileSync("node", [SCRIPT, "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("exist for every app locale with every string", () => {
    const base = names(fs.readFileSync(path.join(RES, "values", "strings.xml"), "utf8"));
    expect(valuesDirs()).toHaveLength(LOCALES.length);
    for (const d of valuesDirs()) {
      expect(names(fs.readFileSync(path.join(RES, d, "strings.xml"), "utf8"))).toEqual(base);
    }
  });

  it("keeps the name placeholder wherever the English has one", () => {
    for (const d of valuesDirs()) {
      const xml = fs.readFileSync(path.join(RES, d, "strings.xml"), "utf8");
      for (const name of ["files_provider_name_taken", "files_provider_file_locked", "files_provider_upload_failed_title"]) {
        expect(xml).toMatch(new RegExp(`<string name="${name}">[^<]*%1\\$s[^<]*</string>`));
      }
    }
  });

  it("every resource the Kotlin reads exists, and every generated one is read", () => {
    const kotlin = fs
      .readdirSync(KOTLIN)
      .map((f) => fs.readFileSync(path.join(KOTLIN, f), "utf8"))
      .join("\n");
    const used = new Set([...kotlin.matchAll(/R\.string\.(\w+)/g)].map((m) => m[1]));
    const defined = names(fs.readFileSync(path.join(RES, "values", "strings.xml"), "utf8"));
    expect([...used].filter((n) => !defined.includes(n))).toEqual([]);
    expect(defined.filter((n) => !used.has(n))).toEqual([]);
  });

  it("has no literal English sentence the user can see in the Kotlin", () => {
    // The sentences that used to be literals, and the shape of any new one
    // handed to the picker or a notification.
    const sentences = [
      "Open the dosya.dev app to sign in",
      "Unlock the dosya.dev app to continue",
      "dosya.dev is unreachable.",
      "was not saved to dosya.dev",
      "The upload failed",
      "File picker uploads",
      "is locked. Open it in the dosya.dev app.",
      "Workspaces can be",
      "Moving between workspaces",
      "Folder names on dosya.dev",
      "to its 20th copy is taken",
    ];
    for (const file of fs.readdirSync(KOTLIN)) {
      const text = fs.readFileSync(path.join(KOTLIN, file), "utf8");
      for (const s of sentences) expect(`${file}: ${text.includes(s)}`).toBe(`${file}: false`);
      const shown = [
        ...text.matchAll(/(?:UnsupportedOperationException|setContentTitle|setContentText|NotificationChannel\(CHANNEL,)\(?\s*"([^"]*)"/g),
      ].map((m) => m[1]);
      expect(shown).toEqual([]);
    }
  });
});
