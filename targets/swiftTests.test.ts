import { execFileSync, spawnSync } from "child_process";
import path from "path";

/**
 * The extensions' Swift logic (refresh lock and policy, upload retry, share
 * item types, browser model) has macOS tests in scripts/swift-tests. They need
 * swiftc, so they run wherever it exists (any Mac with Xcode) and are skipped
 * elsewhere, rather than living in a script nobody remembers to run.
 */
const hasSwift = process.platform === "darwin" && spawnSync("xcrun", ["--find", "swiftc"]).status === 0;
const maybe = hasSwift ? it : it.skip;

describe("extension Swift tests", () => {
  maybe(
    "pass",
    () => {
      const script = path.join(__dirname, "..", "scripts", "swift-tests", "run.sh");
      const out = execFileSync("bash", [script], { encoding: "utf8", stdio: "pipe" });
      expect(out).not.toContain("FAIL");
    },
    600_000,
  );
});
