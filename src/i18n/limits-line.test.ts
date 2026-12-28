/**
 * The file-request limits line (file-requests.description.hassize) is one ICU
 * message with three selects, and its shape is easy to break per locale: the
 * German catalog shipped with the hasExtensions clause both inside and after
 * the hasMaxFiles select, so "Max. 5 MB pro Datei · 3 Dateien · nur jpg, pdf
 * · nur jpg, pdf" named the extensions twice. The translations themselves are
 * free; what every locale must agree on is that each limit the request has
 * appears exactly once, and each limit it lacks not at all.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "./locales.ts";
import { parseIcu, formatIcu } from "./icu.ts";

const KEY = "file-requests.description.hassize";
// Sentinels that cannot occur in any language's own words.
const SIZE = "@@size@@";
const EXT = "@@ext@@";

describe("the limits line names each limit exactly once in every language", () => {
  const bad: string[] = [];

  it("all shipped locales and English", () => {
    for (const locale of [...LOCALES, "en"]) {
      const messages = JSON.parse(
        readFileSync(join(__dirname, "messages", `${locale}.json`), "utf8"),
      ) as Record<string, string>;
      const msg = messages[KEY];
      if (!msg) {
        bad.push(`${locale}: ${KEY} missing`);
        continue;
      }
      const ast = parseIcu(msg);
      for (const hasSize of ["true", "false"])
        for (const hasMaxFiles of ["true", "false"])
          for (const hasExtensions of ["true", "false"]) {
            const out = formatIcu(ast, {
              hasSize, hasMaxFiles, hasExtensions,
              size: SIZE, count: 3, extensions: EXT,
            }, locale);
            const sizes = out.split(SIZE).length - 1;
            const exts = out.split(EXT).length - 1;
            const wantSize = hasSize === "true" ? 1 : 0;
            const wantExt = hasExtensions === "true" ? 1 : 0;
            if (sizes !== wantSize || exts !== wantExt)
              bad.push(`${locale} size=${hasSize} max=${hasMaxFiles} ext=${hasExtensions}: ${JSON.stringify(out)}`);
          }
    }
    expect(bad).toEqual([]);
  });
});
