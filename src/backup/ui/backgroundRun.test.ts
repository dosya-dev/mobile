import { backgroundRunLine, lastBackgroundRun } from "./backgroundRun";
import type { BackupRunRecord } from "@/backup/history";

const NOW = Date.UTC(2026, 11, 27, 9, 0, 0); // 09:00 UTC
const sec = (ms: number) => Math.floor(ms / 1000);
const run = (o: Partial<BackupRunRecord>): BackupRunRecord => ({
  id: "r", workspace_name: null, uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: sec(NOW), ...o,
});

describe("lastBackgroundRun", () => {
  it("finds the newest run the OS woke while the app was not in front", () => {
    const history = [
      run({ at: sec(NOW) - 600, window_kind: "foreground", uploaded: 9 }),
      run({ at: sec(NOW) - 6 * 3600, window_kind: "relaunch", settled: 24, uploaded: 30 }),
      run({ at: sec(NOW) - 8 * 3600, window_kind: "processing", settled: 3 }),
    ];
    expect(lastBackgroundRun(history, NOW)).toEqual({ at: sec(NOW) - 6 * 3600, files: 24 });
  });

  it("ignores runs older than a day, runs the user started, and rows with no kind", () => {
    expect(lastBackgroundRun([run({ at: sec(NOW) - 30 * 3600, window_kind: "worker", settled: 5 })], NOW)).toBeNull();
    expect(lastBackgroundRun([run({ at: sec(NOW) - 60, window_kind: "launch", uploaded: 5 })], NOW)).toBeNull();
    expect(lastBackgroundRun([run({ at: sec(NOW) - 60, uploaded: 5 })], NOW)).toBeNull();
    expect(lastBackgroundRun([], NOW)).toBeNull();
  });

  it("looks past wakes that did nothing, but shows a run that found nothing", () => {
    const worked = run({ at: sec(NOW) - 600, window_kind: "relaunch", settled: 24, outcome: "ran" });
    for (const outcome of ["coalesced", "skipped-busy", "skipped-locked", "skipped-policy"]) {
      expect(lastBackgroundRun([run({ window_kind: "relaunch", settled: 0, outcome }), worked], NOW)?.files).toBe(24);
    }
    expect(lastBackgroundRun([run({ window_kind: "relaunch", settled: 3, outcome: "skipped-policy" }), worked], NOW)?.files).toBe(3);
    expect(lastBackgroundRun([run({ window_kind: "worker", settled: 0, outcome: "ran" }), worked], NOW)?.files).toBe(0);
  });

  it.each(["charge", "refresh"])("counts a %s window as background work", (window_kind) => {
    expect(lastBackgroundRun([run({ at: sec(NOW) - 60, window_kind, settled: 12 })], NOW)?.files).toBe(12);
  });

  it("counts a worker run without JS as background work", () => {
    expect(lastBackgroundRun([run({ at: sec(NOW) - 60, window_kind: "worker-native", settled: 40, outcome: "ran" })], NOW)?.files).toBe(40);
  });

  it("adds what the native part sent to the JS window of the same worker run", () => {
    const js = run({ at: sec(NOW) - 60, window_kind: "worker", window_ms: 300_000, settled: 2, outcome: "ran" });
    const native = (at: number) => run({ at, window_kind: "worker-native", settled: 40, outcome: "ran" });
    const upload = run({ at: sec(NOW) - 70, uploaded: 2 });
    expect(lastBackgroundRun([js, upload, native(sec(NOW) - 90)], NOW)).toEqual({ at: sec(NOW) - 60, files: 42 });
    // An earlier run of its own is not this one's.
    expect(lastBackgroundRun([js, native(sec(NOW) - 3600)], NOW)?.files).toBe(2);
    expect(lastBackgroundRun([js, run({ at: sec(NOW) - 80, window_kind: "worker", settled: 1 }), native(sec(NOW) - 90)], NOW)?.files).toBe(2);
  });

  it("falls back to the uploaded count for rows without a settled figure", () => {
    expect(lastBackgroundRun([run({ at: sec(NOW) - 60, window_kind: "worker", uploaded: 7 })], NOW)?.files).toBe(7);
  });
});

describe("backgroundRunLine", () => {
  it("says there was none rather than claiming background work", () => {
    expect(backgroundRunLine(null)).toBe("No background run yet tonight.");
  });

  it("reports the time and the file count, singular and plural", () => {
    const at = sec(Date.UTC(2026, 11, 27, 3, 12, 0));
    expect(backgroundRunLine({ at, files: 24 })).toMatch(/^Last background run \d{1,2}:\d{2}( [AP]M)?, 24 files\.$/);
    expect(backgroundRunLine({ at, files: 1 })).toMatch(/, 1 file\.$/);
  });
});
