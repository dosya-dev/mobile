import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "@/i18n/locales";

const dir = __dirname;
const root = join(dir, "../../..");

describe("country name tables", () => {
  it("has one table per app language", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort();
    expect(files).toEqual([...LOCALES].sort());
  });

  // Intl.DisplayNames output follows the runtime's CLDR data, so the re-run only proves anything on the
  // CLDR the tables were built from (recorded in index.ts); a newer Node in CI would legitimately differ.
  const builtWith = /^\/\/ CLDR (\S+)$/m.exec(readFileSync(join(dir, "index.ts"), "utf8"))?.[1];
  it("records the CLDR version it was generated from", () => {
    expect(builtWith).toMatch(/^\d+\.\d+/);
  });
  (builtWith === process.versions.cldr ? it : it.skip)("is deterministic: re-running the generator changes nothing", () => {
    const read = () => readdirSync(dir).filter((f) => f.endsWith(".json") || f === "index.ts").sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]);
    const before = read();
    execFileSync("node", ["scripts/gen-country-names.mjs"], { cwd: root });
    expect(read()).toEqual(before);
  });
});
