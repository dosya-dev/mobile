import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * react-native-carplay 2.4.1-beta.0 resolves template images with a bare
 * require() of react-native/Libraries/Image/resolveAssetSource. React Native
 * 0.81 turned that module into an ES default export, so the require returns
 * { default } and the first template whose rows carry an `image` throws
 * "Object is not a function" - a blank CarPlay screen in Release. The
 * patch in patches/react-native-carplay+*.patch swaps it for the public
 * Image.resolveAssetSource; this pins the patch so a dependency bump that
 * drops it is caught before a build.
 */
describe("react-native-carplay image resolver patch", () => {
  it("uses Image.resolveAssetSource instead of the private module require", () => {
    const src = readFileSync(join(__dirname, "../../node_modules/react-native-carplay/lib/templates/Template.js"), "utf8");
    expect(src).toContain("react_native_1.Image.resolveAssetSource(");
    expect(src).not.toContain("require('react-native/Libraries/Image/resolveAssetSource')");
  });
});
