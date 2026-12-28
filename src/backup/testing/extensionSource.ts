import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The photo library extension's Swift as text, for tests that hold it against
 * the app and the server: it is compiled apart from both, so nothing else
 * notices when a name changes on one side only. Jest-only.
 */
const TARGET = join(__dirname, "../../../targets/photos-upload");

export function extensionSource(file: string): string {
  return readFileSync(join(TARGET, file), "utf8");
}

/** The text a Swift `static let` holds. */
export function swiftConstant(source: string, name: string): string {
  const m = new RegExp(`static let ${name}(?:: \\w+)? = "([^"]*)"`).exec(source);
  if (!m) throw new Error(`no Swift constant ${name}`);
  return m[1];
}

/** Every SQL statement of UploadLedger.swift by the function that runs it, in
 * the order written, with the constants filled in. */
export function extensionStatements(): Record<string, string[]> {
  const source = extensionSource("UploadLedger.swift");
  const tooLarge = swiftConstant(source, "tooLargeCode");
  const out: Record<string, string[]> = {};
  for (const part of source.split(/\bfunc /).slice(1)) {
    const name = /^\w+/.exec(part)![0];
    const found = [...part.matchAll(/"""\n([\s\S]*?)"""|"((?:SELECT|INSERT|UPDATE|DELETE)\b[^"\n]*)"/g)]
      .map((m) => (m[1] ?? m[2]).replaceAll("\\(Self.tooLargeCode)", tooLarge).trim());
    if (found.length > 0) out[name] = [...(out[name] ?? []), ...found];
  }
  return out;
}
