import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

/**
 * The Android backup widget reads its words from res/values/strings.xml and
 * its per-language copies, generated from the app's own translations by scripts/gen-widget-strings.mjs.
 * A literal English string in the Kotlin or the layouts shows English in every
 * language, so this checks the code as well as the generated files.
 */
const ANDROID = path.join(__dirname, "android", "src", "main");
const RES = path.join(ANDROID, "res");
const SCRIPT = path.join(__dirname, "..", "..", "scripts", "gen-widget-strings.mjs");
const LOCALES = fs
  .readdirSync(path.join(__dirname, "..", "..", "src", "i18n", "messages"))
  .map((f) => f.replace(/\.json$/, ""));

describe("Android backup widget strings", () => {
  it("are generated from the app messages", () => {
    expect(() => execFileSync("node", [SCRIPT, "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("exist for every app locale with every string", () => {
    const base = fs.readFileSync(path.join(RES, "values", "strings.xml"), "utf8");
    const names = [...base.matchAll(/<string name="(\w+)"/g)].map((m) => m[1]);
    const dirs = fs.readdirSync(RES).filter((d) => d.startsWith("values"));
    expect(dirs).toHaveLength(LOCALES.length);
    for (const d of dirs) {
      const xml = fs.readFileSync(path.join(RES, d, "strings.xml"), "utf8");
      expect([...xml.matchAll(/<string name="(\w+)"/g)].map((m) => m[1])).toEqual(names);
    }
  });

  it("keeps the clock placeholder in every today wording", () => {
    for (const d of fs.readdirSync(RES).filter((x) => x.startsWith("values"))) {
      const xml = fs.readFileSync(path.join(RES, d, "strings.xml"), "utf8");
      expect(xml).toMatch(/<string name="widget_today_time">[^<]*%1\$s[^<]*<\/string>/);
    }
  });

  it("has no literal English in the renderer or the layouts", () => {
    const kotlin = fs.readFileSync(path.join(ANDROID, "java", "dev", "dosya", "backupstatus", "WidgetRenderer.kt"), "utf8");
    const build = kotlin.slice(kotlin.indexOf("fun facts("));
    for (const word of ["\"Backing up\"", "\"Protected\"", "\"Free\"", "\"Used\"", "\"Progress\"", "\"Last backup\""]) {
      expect(build).not.toContain(word);
    }
    for (const file of fs.readdirSync(path.join(RES, "layout"))) {
      const xml = fs.readFileSync(path.join(RES, "layout", file), "utf8");
      const literals = [...xml.matchAll(/android:text="([^"@]+)"/g)].map((m) => m[1]);
      // The brand and the "42%" design-time sample are not words to translate.
      expect(literals.filter((t) => t !== "dosya.dev" && !/^\d+%$/.test(t))).toEqual([]);
    }
  });
});
