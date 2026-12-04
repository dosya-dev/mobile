import fs from "fs";
import path from "path";

/**
 * targets/_core holds the Swift every dosya extension compiles (session, API
 * client, upload). Each consumer links it as Core_<name>.swift symlinks rather
 * than copies, so a fix lands in all extensions at once. apple-targets' own
 * `_shared` folder is not used: it also compiles into the main app.
 */
/** Shared folder -> symlink prefix. _ui is the SwiftUI browser (not in Files). */
const SHARED = { _core: "Core_", _ui: "UI_" } as const;
const CONSUMERS: Record<string, (keyof typeof SHARED)[]> = {
  "files-provider": ["_core"],
  imessage: ["_core", "_ui"],
  share: ["_core", "_ui"],
};

const swiftIn = (dir: string) => fs.readdirSync(path.join(__dirname, dir)).filter((f) => f.endsWith(".swift"));

describe("extension core links", () => {
  it.each(Object.entries(CONSUMERS))("%s links every shared file as a symlink", (target, groups) => {
    for (const group of groups) {
      for (const file of swiftIn(group)) {
        const link = path.join(__dirname, target, `${SHARED[group]}${file}`);
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
        expect(fs.readlinkSync(link)).toBe(`../${group}/${file}`);
      }
    }
  });

  it("no target keeps its own copy of a shared file", () => {
    for (const [target, groups] of Object.entries(CONSUMERS)) {
      for (const group of groups) {
        for (const file of swiftIn(group)) {
          expect(fs.existsSync(path.join(__dirname, target, file))).toBe(false);
        }
      }
    }
  });
});
