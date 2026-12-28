import type { ExpoConfig } from "expo/config";

/**
 * iOS throws when a launch handler is registered for an identifier missing
 * from this list, and a dropped entry shows up only as backups that never run.
 */
it("permits every background task the native modules register", () => {
  const load = (m: { default: ExpoConfig | (() => ExpoConfig) }) => (typeof m.default === "function" ? m.default() : m.default);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const plist = load(require("./app.config")).ios?.infoPlist ?? {};
  expect(plist.BGTaskSchedulerPermittedIdentifiers).toEqual([
    "com.expo.modules.backgroundtask.processing",
    "dev.dosya.personas.read",
    "dev.dosya.backup.charge",
    "dev.dosya.backup.refresh",
    "dev.dosya.app.personas.continue.*",
  ]);
  expect(plist.UIBackgroundModes).toEqual(expect.arrayContaining(["fetch", "processing"]));
});
