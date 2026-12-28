/**
 * Android's backup worker (Kotlin), the app and the server agree on names only
 * by spelling them alike. The Kotlin and the server are read as text here and
 * held against what this app uses. That the worker's statements do on the
 * app's tables what they should is workerContract.test.ts's to show.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { memoryDatabase, type MemoryDatabase } from "./testing/memorySqlite";
import statements from "./testing/workerStatements.json";

const mockDb = { current: null as null | MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));

import { buildWorkerConfig, readNativePass, type WorkerWindowEvent } from "../../modules/dosya-backup-service";
import { NATIVE_WORKER_WINDOW_KIND, openHistory } from "./history";
import { FOLDER_CACHE_MAX_AGE_MS, JS_WINDOW_MAX_AGE_MS, nativeAddedKey, nativeUnavailableKey, nativeWatermarkKey, openLedger, WAIT_LIMIT_AGE_MS, WORKER_STATE_KEYS } from "./ledger";
import { livePhotoLedgerId } from "./livePhoto";
import { MOTION_PHOTO_HEADER_BYTES } from "./motionPhoto";
import { MAX_SINGLE_SHOT } from "./orchestrator";
import { DEFAULT_BUSY_HOLD_MS, SERVER_ERROR_HOLD_MS } from "./transport/outcomes";

const MOBILE = join(__dirname, "../..");
const ANDROID = join(MOBILE, "modules/dosya-backup-service/android/src");
const MAIN = join(ANDROID, "main/java/dev/dosya/backupservice");
const TESTS = join(ANDROID, "test/java/dev/dosya/backupservice");
const kotlin = (name: string): string => readFileSync(join(MAIN, `${name}.kt`), "utf8");
const api = (path: string): string => readFileSync(join(MOBILE, "../api/src", path), "utf8");
const app = (path: string): string => readFileSync(join(MOBILE, path), "utf8");
const all = (text: string, re: RegExp): string[] => [...new Set([...text.matchAll(re)].map((m) => m[1]))].sort();
/** Kotlin without its comments, which name what the code must not do. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** The text or number a Kotlin `const val` holds. */
function constant(source: string, name: string): string | number {
  const m = new RegExp(`const val ${name}(?:: \\w+)? =\\s*(.+)$`, "m").exec(source);
  if (!m) throw new Error(`no Kotlin constant ${name}`);
  const text = /^"([^"]*)"$/.exec(m[1]);
  if (text) return text[1];
  const factors = m[1].split("*").map((f) => Number(f.trim().replace(/[_L]/g, "")));
  if (factors.some((f) => !Number.isFinite(f))) throw new Error(`${name} is ${m[1]}`);
  return factors.reduce((a, b) => a * b, 1);
}

/** The body of the function or class that starts with `head`, up to a closing brace at its own depth. */
function block(source: string, head: string): string {
  const from = source.indexOf(head);
  if (from < 0) throw new Error(`no ${head}`);
  const indent = /[ ]*$/.exec(source.slice(0, from))![0];
  const end = source.indexOf(`\n${indent}}`, from);
  return source.slice(from, end);
}

const ledger = kotlin("Ledger");
const uploader = kotlin("Uploader");
const workerApi = kotlin("WorkerApi");
const config = kotlin("WorkerConfig");

describe("the ledger", () => {
  beforeAll(async () => {
    mockDb.current = memoryDatabase();
    await openLedger();
    await openHistory();
  });
  const names = (sql: string): string[] => (mockDb.current!.db.prepare(sql).all() as { name: string }[]).map((r) => r.name);

  it("every statement in the Kotlin is one the app's test runs, letter for letter", () => {
    // Joined the way the compiler joins them.
    const written = [...kotlin("WorkerSql").matchAll(/const val \w+ =\s*((?:"[^"]*"(?:\s*\+\s*)?)+)/g)].map((m) => [...m[1].matchAll(/"([^"]*)"/g)].map((p) => p[1]).join(""));
    expect([...written].sort()).toEqual(Object.values(statements).sort());
    // And there are no others.
    for (const file of readdirSync(MAIN).filter((f) => f.endsWith(".kt") && f !== "WorkerSql.kt")) {
      expect({ file, sql: code(readFileSync(join(MAIN, file), "utf8")).match(/"(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b[^"]*"/g) }).toEqual({ file, sql: null });
    }
    // Android would otherwise put its own android_metadata table into the file.
    expect(kotlin("AndroidSqlDb")).toContain("OPEN_READWRITE or SQLiteDatabase.NO_LOCALIZED_COLLATORS");
    expect(kotlin("AndroidSqlDb")).not.toMatch(/CREATE_IF_NECESSARY|enableWriteAheadLogging|ENABLE_WRITE_AHEAD_LOGGING/);
  });

  it("the columns and tables it asks for are there", () => {
    const needed = /NEEDED_COLUMNS = listOf\(([\s\S]*?)\n {4}\)/.exec(ledger)![1];
    const columns = names("PRAGMA table_info(backup_assets)");
    expect(columns).toEqual(expect.arrayContaining(all(needed, /"(\w+)"/g)));
    expect(names("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual(expect.arrayContaining(all(/NEEDED_TABLES = listOf\((.*)\)/.exec(ledger)![1], /"(\w+)"/g)));
    // Every column a statement writes is asked for, or the worker would find out halfway.
    const set = Object.values(statements).filter((s) => s.startsWith("UPDATE backup_assets SET")).map((s) => s.split(" SET ")[1].split(" WHERE ")[0]).join(", ");
    expect(all(needed, /"(\w+)"/g)).toEqual(expect.arrayContaining(all(set, /(?:^|, )(\w+) = /g)));
  });

  it("uses the statuses, the owner and the keys the app knows", () => {
    const text = Object.values(statements).join("\n");
    const known = all(/type AssetStatus = ([^;]*);/.exec(app("src/backup/ledger.ts"))![1], /"(\w+)"/g);
    const used = all(text, /\bstatus = '(\w+)'/g);
    expect(used).toEqual(["error", "pending", "skipped_large", "uploaded"]);
    expect(known).toEqual(expect.arrayContaining(used));
    expect(all(text, /lease_owner = '(\w+)'/g)).toEqual(["worker"]);
    expect(app("src/backup/ledger.ts")).toMatch(/type LeaseOwner = "app" \| "ext" \| "worker"/);
    expect(constant(ledger, "LAST_JS_WINDOW_AT")).toBe(WORKER_STATE_KEYS.lastJsWindowAt);
    expect(constant(ledger, "JS_REQUESTED")).toBe(WORKER_STATE_KEYS.jsRequested);
    expect(ledger).toContain(`fun watermarkKey(workspaceId: String) = "${nativeWatermarkKey("$workspaceId")}"`);
    expect(ledger).toContain(`fun addedKey(workspaceId: String) = "${nativeAddedKey("$workspaceId")}"`);
    expect(ledger).toContain(`fun unavailableKey(workspaceId: String) = "${nativeUnavailableKey("$workspaceId")}"`);
    expect(statements.recordRun).toContain(`'android', '${NATIVE_WORKER_WINDOW_KIND}'`);
  });

  it("counts in the app's limits", () => {
    expect(constant(uploader, "MAX_SINGLE_SHOT")).toBe(MAX_SINGLE_SHOT);
    expect(constant(kotlin("JsDue"), "MAX_AGE_MS")).toBe(JS_WINDOW_MAX_AGE_MS);
    expect(constant(ledger, "FOLDER_MAX_AGE_MS")).toBe(FOLDER_CACHE_MAX_AGE_MS);
    expect(constant(ledger, "WAIT_LIMIT_AGE_MS")).toBe(WAIT_LIMIT_AGE_MS);
    expect(constant(kotlin("Outcomes"), "SERVER_ERROR_HOLD_MS")).toBe(SERVER_ERROR_HOLD_MS);
    expect(constant(kotlin("Outcomes"), "DEFAULT_BUSY_HOLD_MS")).toBe(DEFAULT_BUSY_HOLD_MS);
    expect(constant(kotlin("MotionPhoto"), "HEADER_BYTES")).toBe(MOTION_PHOTO_HEADER_BYTES);
    expect(app("src/backup/background.ts")).toContain("export const WORKER_BUDGET_BATTERY_MS = 4 * 60_000;");
    expect(constant(kotlin("RunPlan"), "BATTERY_MS")).toBe(4 * 60_000);
    expect(constant(kotlin("Discovery"), "PAIR_SUFFIX")).toBe(livePhotoLedgerId(""));
  });
});

describe("the config", () => {
  const built = buildWorkerConfig({
    apiBaseUrl: "https://api.example/", destinations: [{ id: "w1", name: "W" }], deviceFolderName: "Pixel", ledgerPath: "/x/backup.db",
    filters: { mediaTypes: ["photo", "video"], albumMode: "include", albumIds: ["7"], dateFloor: 1, maxBytes: 2 },
    session: { access: "a", refresh: "r" }, userId: "u1", deviceId: "d1", wifiOnly: true, chargingOnly: false, minBatteryPercent: 20,
  })!;
  const parse = block(config, "fun parse(json: JSONObject)");

  it("is read by the keys the app writes, all of them", () => {
    expect(all(parse, /\bjson\.\w+\("(\w+)"/g).concat("session").sort()).toEqual(Object.keys(built).sort());
    expect(all(parse, /\bfilters\.\w+\("(\w+)"\)/g)).toEqual(Object.keys(built.filters).sort());
    expect(all(block(config, "fun session(json: JSONObject)"), /pair\.text\("(\w+)"\)/g)).toEqual(Object.keys(built.session!).sort());
    expect(constant(config, "VERSION")).toBe(built.v);
    // The media types it knows are the ones the app has.
    expect(all(kotlin("Discovery"), /"(\w+)" to \d/g)).toEqual([...built.filters.mediaTypes].sort());
  });

  it("the module has every function the app looks for", () => {
    const module = kotlin("DosyaBackupServiceModule");
    for (const name of ["setWorkerConfig", "clearWorkerConfig", "workerSessionState", "ledgerHandoff"]) expect(module).toContain(`AsyncFunction("${name}")`);
    expect(module).toContain('Function("workerConfigPresent")');
    expect(all(module, /mapOf\("present" to [^\n]*"(\w+)" to /g)).toEqual(["endedAt"]);
  });

  it("what the pass did is told in the words the app and the server read", () => {
    const told = all(block(kotlin("NativePass"), "fun toMap()").split("companion")[0] + '\n', /"(\w+)" to /g);
    const read = Object.keys(readNativePass({ nativePass: {} } as unknown as WorkerWindowEvent)!).sort();
    expect(told).toEqual(read);
    expect(kotlin("BackupWindows")).toContain('"nativePass" to nativePass');
    for (const key of read) expect(api("lib/backup-telemetry.ts")).toMatch(new RegExp(`\\b${key}\\b`));
  });
});

describe("the server", () => {
  const native = [uploader, kotlin("Folders"), workerApi].join("\n");

  it("lets the worker's session call every route the worker calls", () => {
    const scope = api("lib/access/linked-scope.ts");
    const routes = all(native, /"(\/api\/[\w/-]+)"/g);
    expect(routes).toEqual([
      "/api/auth/mobile/refresh", "/api/backup/check", "/api/folders", "/api/upload/complete-direct", "/api/upload/init-batch", "/api/upload/resign-direct",
    ]);
    for (const route of routes) expect(scope).toContain(`"POST ${route}"`);
    expect(api("pages/api/auth/mobile/linked-session.ts")).toMatch(/LINKED_SESSION_PURPOSES[^;]*"backup"/);
  });

  it("reads what the worker sends, under the same names", () => {
    const init = block(uploader, "private suspend fun open(");
    const entry = api("pages/api/upload/init-batch.ts");
    const sent = all(init, /\.put\("(\w+)"/g);
    expect(sent).toEqual(["client_ref", "file_name", "file_size", "files", "folder_id", "mime_type"]);
    for (const key of sent.filter((k) => k !== "files")) expect(entry).toContain(`f.${key}`);
    expect(entry).toContain("payload.files");
    expect(entry).toContain("payload.workspace_id");
    expect(uploader).toContain('.put("workspace_id", config.workspaceId)');

    const done = block(uploader, "private suspend fun complete(");
    const complete = api("pages/api/upload/complete-direct.ts");
    expect(all(done, /\.put\("(\w+)"/g)).toEqual(["fingerprint", "session_id", "sessions", "source_created_at", "source_modified_at"]);
    for (const key of ["session_id", "fingerprint", "source_created_at", "source_modified_at"]) expect(complete).toContain(`e.${key}`);
    expect(complete).toContain("payload.sessions");

    expect(uploader).toContain('put("session_ids"');
    expect(api("pages/api/upload/resign-direct.ts")).toContain("payload.session_ids");
    expect(uploader).toContain('put("fingerprints"');
    expect(api("pages/api/backup/check.ts")).toContain("payload.fingerprints");
    expect(workerApi).toContain('put("refresh_token"');
    expect(api("pages/api/auth/mobile/refresh.ts")).toContain("refresh_token");
    expect(all(kotlin("Folders"), /\.put\("(\w+)"/g)).toEqual(["name", "parent_id", "workspace_id"]);
  });

  it("answers under the names the worker reads", () => {
    const init = api("pages/api/upload/init-batch.ts");
    for (const key of all(block(uploader, "private suspend fun open("), /upload\.\w+\("(\w+)"\)/g)) expect(init).toMatch(new RegExp(`interface Upload \\{[^}]*\\b${key}\\b`));
    const complete = api("pages/api/upload/complete-direct.ts");
    for (const list of all(block(uploader, "private suspend fun complete("), /objects\("(\w+)"\)/g)) expect(complete).toMatch(new RegExp(`json\\(\\{[^}]*\\b${list}\\b`));
    for (const key of ["access_token", "refresh_token"]) {
      expect(workerApi).toContain(`textOrNull("${key}")`);
      expect(api("pages/api/auth/mobile/refresh.ts")).toMatch(new RegExp(`\\b${key}\\b`));
    }
    expect(uploader).toContain('optJSONObject("existing")');
    expect(api("pages/api/backup/check.ts")).toMatch(/json\(\{ ok: true, existing/);
    expect(init).toContain(`code: "${constant(uploader, "DIRECT_UNAVAILABLE")}"`);
    expect(api("lib/upload/init-gates.ts")).toContain(String(constant(uploader, "FOLDER_GONE")));
  });

  it("asks for no more at once than a call may hold", () => {
    const max = (text: string, name: string): number => Number(new RegExp(`${name} = (\\d+);`).exec(text)![1]);
    expect(constant(uploader, "BATCH")).toBeLessThanOrEqual(max(api("pages/api/upload/init-batch.ts"), "INIT_BATCH_MAX"));
    // Uploads of an earlier run are asked about a whole batch at a time.
    expect(constant(uploader, "BATCH")).toBeLessThanOrEqual(max(api("pages/api/upload/complete-direct.ts"), "COMPLETE_DIRECT_MAX"));
  });
});

it("the Kotlin tests read the app's own fixtures: there is no copy to fall behind", () => {
  const pure = readFileSync(join(TESTS, "PureTest.kt"), "utf8") + readFileSync(join(TESTS, "OutcomesTest.kt"), "utf8");
  const read = /File\("([./]+)\$path"\)/.exec(readFileSync(join(TESTS, "Shared.kt"), "utf8"))![1];
  // Gradle runs them in the module's android folder.
  const root = join(ANDROID, "..", read);
  for (const file of readdirSync(join(__dirname, "testing")).filter((f) => f.endsWith(".json"))) {
    expect(pure).toContain(`appSource("src/backup/testing/${file}")`);
    expect(readFileSync(join(root, "src/backup/testing", file)).equals(readFileSync(join(__dirname, "testing", file)))).toBe(true);
    expect(existsSync(join(ANDROID, "test/resources", file))).toBe(false);
  }
});

it("a run of the worker starts no service and asks for no exemption", () => {
  const files = readdirSync(MAIN).filter((f) => f.endsWith(".kt"));
  const starts = files.filter((f) => /\b(startService|startForegroundService|startForeground|setForeground|setForegroundAsync|getForegroundInfo|ForegroundInfo|setExpedited|bindService)\b/.test(code(readFileSync(join(MAIN, f), "utf8"))));
  // The service of a backup the user can see, started from the screen.
  expect(starts.sort()).toEqual(["BackupForegroundService.kt", "DosyaBackupServiceModule.kt"]);
  for (const f of files.filter((name) => !starts.includes(name))) {
    expect({ f, uses: /BackupForegroundService|DosyaBackupServiceModule\b/.test(code(readFileSync(join(MAIN, f), "utf8"))) }).toEqual({ f, uses: false });
  }
  const manifest = readFileSync(join(ANDROID, "main/AndroidManifest.xml"), "utf8");
  expect(manifest + app("app.config.ts")).not.toContain("REQUEST_IGNORE_BATTERY_OPTIMIZATIONS");
});
