/**
 * The vectors the native uploader is held to: Android's worker works out the
 * same fingerprint in Kotlin, and one byte of difference would upload a whole
 * library again. Made with the app's own computeFingerprint over real files.
 *
 * To write the file anew: UPDATE_FINGERPRINT_VECTORS=1 npx jest fingerprintVectors
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// As the native reader: from `position`, up to `length` bytes, whatever is
// left near the end of the file; standard base64 in one line. An empty file is
// the exception, Android's throws there: no engine asks for one.
jest.mock("expo-file-system/legacy", () => ({
  EncodingType: { Base64: "base64" },
  readAsStringAsync: jest.fn(async (path: string, o: { encoding: string; position: number; length: number }) => {
    if (o.encoding !== "base64") throw new Error("not base64");
    const { readFileSync: read } = jest.requireActual<typeof import("node:fs")>("node:fs");
    return read(path).subarray(o.position, o.position + o.length).toString("base64");
  }),
}));
jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: jest.fn(async (_alg: string, data: string) =>
    jest.requireActual<typeof import("node:crypto")>("node:crypto").createHash("sha256").update(data, "utf8").digest("hex")),
}));

import { computeFingerprint } from "./fingerprint";

const FILE = join(__dirname, "testing/fingerprintVectors.json");
const PATTERN = "byte[i] = (i * 31 + (i >> 8) * 7 + 11) & 0xff";
const SIZES = [0, 1, 65535, 65536, 65537, 200000];

function content(size: number): Buffer {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) b[i] = (i * 31 + (i >> 8) * 7 + 11) & 0xff;
  return b;
}

it("the stored vectors are what the app computes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fingerprint-"));
  try {
    const vectors: { size: number; sha256: string }[] = [];
    for (const size of SIZES) {
      const path = join(dir, String(size));
      writeFileSync(path, content(size));
      vectors.push({ size, sha256: await computeFingerprint(path, size) });
    }
    const made = { pattern: PATTERN, vectors };
    if (process.env.UPDATE_FINGERPRINT_VECTORS) writeFileSync(FILE, `${JSON.stringify(made, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual(made);
    expect(new Set(vectors.map((v) => v.sha256)).size).toBe(SIZES.length);
    for (const v of vectors) expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
