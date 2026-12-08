import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "@/i18n/locales";

const file = join(__dirname, "dayWords.json");
const root = join(__dirname, "../..");

describe("day word table", () => {
  it("has today and yesterday for every app language", () => {
    const table = JSON.parse(readFileSync(file, "utf8")) as Record<string, { today: string; yesterday: string }>;
    expect(Object.keys(table).sort()).toEqual([...LOCALES].sort());
    for (const w of Object.values(table)) {
      expect(w.today).toBeTruthy();
      expect(w.yesterday).toBeTruthy();
    }
    expect(table.tr).toEqual({ today: "bugün", yesterday: "dün" });
  });

  it("is deterministic: re-running the generator changes nothing", () => {
    const before = readFileSync(file, "utf8");
    execFileSync("node", ["scripts/gen-day-words.mjs"], { cwd: root });
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
