import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/**
 * The slice of expo-sqlite's async database the backup ledger and the run
 * history use, over Node's own SQLite. For tests that want the real SQL to
 * run (migrations, the heal step, the planner's listing order) rather than a
 * hand-written fake of it. Jest-only: nothing in the app imports this.
 */
export interface MemoryDatabase {
  db: DatabaseSync;
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: unknown[]): Promise<{ changes: number; lastInsertRowId: number }>;
  getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, ...params: unknown[]): Promise<T | null>;
}

function bind(params: unknown[]): SQLInputValue[] {
  return params.flat().map((p) => {
    if (p === undefined) return null;
    if (typeof p === "boolean") return p ? 1 : 0;
    return p as SQLInputValue;
  });
}

export function memoryDatabase(db = new DatabaseSync(":memory:")): MemoryDatabase {
  return {
    db,
    async execAsync(sql) { db.exec(sql); },
    async runAsync(sql, ...params) {
      const r = db.prepare(sql).run(...bind(params));
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]) {
      return db.prepare(sql).all(...bind(params)).map((row) => ({ ...row })) as T[];
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]) {
      const row = db.prepare(sql).get(...bind(params));
      return row ? ({ ...row } as T) : null;
    },
  };
}
