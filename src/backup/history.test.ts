const mockRows: any[] = [];
const mockFullCols = ["id", "workspace_name", "uploaded", "deduped", "skipped_large", "failed", "at", "platform", "window_kind", "window_ms", "settled", "planned", "queued", "staging_ms", "outcome"];
const mockSchema = { cols: [...mockFullCols] as string[], log: [] as string[] };
jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(async () => ({
    execAsync: jest.fn(async (sql: string) => {
      mockSchema.log.push(sql);
      if (sql.includes("CREATE TABLE") && mockSchema.cols.length === 0) mockSchema.cols = [...mockFullCols];
      if (sql.includes("ALTER TABLE")) {
        const col = /ADD COLUMN (\w+)/.exec(sql)?.[1] ?? "";
        if (mockSchema.cols.includes(col)) throw new Error(`duplicate column name: ${col}`);
        mockSchema.cols.push(col);
      }
    }),
    runAsync: jest.fn(async (sql: string, ...params: any[]) => {
      const p = params.flat();
      if (sql.includes("DELETE")) {
        if (sql.includes("NOT IN")) {
          // Pruned per kind: the statement touches wakes or plain runs, never both.
          const wakes = sql.includes("window_kind IS NOT NULL");
          const mine = mockRows.filter((r) => (r.window_kind != null) === wakes).sort((a, b) => b.at - a.at).slice(0, p[0]);
          const others = mockRows.filter((r) => (r.window_kind != null) !== wakes);
          mockRows.length = 0;
          mockRows.push(...others, ...mine);
        } else {
          mockRows.length = 0;
        }
      } else if (sql.includes("INSERT")) {
        mockRows.push({
          id: p[0],
          workspace_name: p[1],
          uploaded: p[2],
          deduped: p[3],
          skipped_large: p[4],
          failed: p[5],
          at: p[6],
          platform: p[7],
          window_kind: p[8],
          window_ms: p[9],
          settled: p[10],
          planned: p[11],
          queued: p[12],
          staging_ms: p[13],
          outcome: p[14],
        });
      }
      return { changes: 1 };
    }),
    getAllAsync: jest.fn(async (sql: string, limit: number) => {
      if (sql.includes("PRAGMA table_info")) return mockSchema.cols.map((name) => ({ name }));
      return [...mockRows].sort((a, b) => b.at - a.at).slice(0, limit);
    }),
  })),
}));

import { openHistory, recordBackupRun, getBackupHistory } from "./history";

beforeEach(() => {
  mockRows.length = 0;
  mockSchema.cols = [...mockFullCols];
  mockSchema.log.length = 0;
});

describe("openHistory - additive columns", () => {
  it("adds the wake columns to a table from an earlier build, once", async () => {
    mockSchema.cols = ["id", "workspace_name", "uploaded", "deduped", "skipped_large", "failed", "at"];
    await openHistory();
    const alters = mockSchema.log.filter((s) => s.includes("ALTER TABLE backup_runs"));
    expect(alters).toHaveLength(8);
    expect(alters.join("\n")).toMatch(/ADD COLUMN platform TEXT/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN window_kind TEXT/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN window_ms INTEGER/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN settled INTEGER/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN planned INTEGER/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN queued INTEGER/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN staging_ms INTEGER/);
    expect(alters.join("\n")).toMatch(/ADD COLUMN outcome TEXT/);
    mockSchema.log.length = 0;
    await openHistory();
    expect(mockSchema.log.filter((s) => s.includes("ALTER TABLE"))).toEqual([]);
  });

  it("adds nothing on a fresh install, whose CREATE TABLE already has them", async () => {
    mockSchema.cols = [];
    await openHistory();
    expect(mockSchema.log.filter((s) => s.includes("ALTER TABLE"))).toEqual([]);
  });
});

describe("history", () => {
  it("openHistory is idempotent (no throw on repeated calls)", async () => {
    await openHistory();
    await openHistory();
  });

  it("recordBackupRun inserts a row with a unique id", async () => {
    await recordBackupRun({ workspace_name: "W1", uploaded: 3, deduped: 1, skipped_large: 0, failed: 0, at: 100 });
    const rows = await getBackupHistory();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_name: "W1", uploaded: 3, deduped: 1, skipped_large: 0, failed: 0, at: 100 });
    expect(rows[0].id).toBeTruthy();
  });

  it("records the wake details when given and reads them back; leaves them null otherwise", async () => {
    await recordBackupRun({
      workspace_name: "W1", uploaded: 2, deduped: 0, skipped_large: 0, failed: 0, at: 100,
      platform: "ios", window_kind: "relaunch", window_ms: 25_000, settled: 3, planned: 12, queued: 12, staging_ms: 9_800, outcome: "queued",
    });
    await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 50 });
    const [wake, plain] = await getBackupHistory();
    expect(wake).toMatchObject({ platform: "ios", window_kind: "relaunch", window_ms: 25_000, settled: 3, planned: 12, queued: 12, staging_ms: 9_800, outcome: "queued" });
    expect(plain).toMatchObject({ platform: null, window_kind: null, window_ms: null, settled: null, planned: null, queued: null, staging_ms: null, outcome: null });
  });

  it("getBackupHistory returns rows newest-first", async () => {
    await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 100 });
    await recordBackupRun({ workspace_name: "W1", uploaded: 2, deduped: 0, skipped_large: 0, failed: 0, at: 300 });
    await recordBackupRun({ workspace_name: "W1", uploaded: 3, deduped: 0, skipped_large: 0, failed: 0, at: 200 });
    const rows = await getBackupHistory();
    expect(rows.map((r) => r.at)).toEqual([300, 200, 100]);
  });

  it("assigns distinct ids even for runs recorded in the same second (monotonic seq, not Math.random)", async () => {
    await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 500 });
    await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 500 });
    const rows = await getBackupHistory();
    const ids = rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
  });

  it("respects the limit parameter", async () => {
    for (let i = 0; i < 5; i++) {
      await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: i });
    }
    const rows = await getBackupHistory(2);
    expect(rows).toHaveLength(2);
  });
});

describe("clearHistory", () => {
  it("wipes all recorded runs (account purge on sign-out)", async () => {
    await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 1 });
    const { clearHistory } = require("./history");
    await clearHistory();
    expect(await getBackupHistory()).toHaveLength(0);
  });
});

describe("history pruning", () => {
  it("keeps only the newest 100 runs", async () => {
    for (let i = 0; i < 105; i++) {
      await recordBackupRun({ workspace_name: "W1", uploaded: 1, deduped: 0, skipped_large: 0, failed: 0, at: 1000 + i });
    }
    const rows = await getBackupHistory(500);
    expect(rows).toHaveLength(100);
    expect(rows[0].at).toBe(1104); // newest kept
  });

  it("a night of background wakes does not push the real runs out", async () => {
    await recordBackupRun({ workspace_name: "W1", uploaded: 7, deduped: 0, skipped_large: 0, failed: 0, at: 10 });
    for (let i = 0; i < 105; i++) {
      await recordBackupRun({ workspace_name: null, uploaded: 0, deduped: 0, skipped_large: 0, failed: 0, at: 1000 + i, window_kind: "relaunch" });
    }
    const rows = await getBackupHistory();
    expect(rows.filter((r) => r.window_kind)).toHaveLength(100);
    expect(rows.filter((r) => !r.window_kind)).toMatchObject([{ uploaded: 7, at: 10 }]);
  });
});
