import { readFileSync, readdirSync } from "fs";
import { join } from "path";

/**
 * On iOS Expo delivers a module's event to EVERY module that declares the same
 * name (LegacyEventEmitterCompat), so two modules sharing one get each other's
 * payloads. View events, declared inside `View(...)`, go to their view only.
 */
const MODULES = join(__dirname, "../../modules");

function moduleEvents(): { name: string; module: string }[] {
  return readdirSync(MODULES).flatMap((module) => {
    let files: string[];
    try { files = readdirSync(join(MODULES, module, "ios")).filter((f) => f.endsWith("Module.swift")); } catch { return []; }
    return files.flatMap((file) => {
      const source = readFileSync(join(MODULES, module, "ios", file), "utf8").split(/^\s*View\(/m)[0];
      return [...source.matchAll(/^\s*Events\(([^)]*)\)/gm)]
        .flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((n) => ({ name: n[1], module })));
    });
  });
}

it("no two native modules declare the same event", () => {
  const events = moduleEvents();
  expect(events.length).toBeGreaterThan(3);
  const shared = events.filter((e) => events.some((o) => o.name === e.name && o.module !== e.module));
  expect(shared).toEqual([]);
});
