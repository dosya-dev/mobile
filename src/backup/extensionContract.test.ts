/**
 * The photo library extension (Swift), the app and the server agree on names
 * only by spelling them alike. The Swift and the server are read as text here
 * and held against what this app uses.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { memoryDatabase, type MemoryDatabase } from "./testing/memorySqlite";
import { extensionSource, extensionStatements, swiftConstant } from "./testing/extensionSource";

const mockDb = { current: null as null | MemoryDatabase };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));

import { APP_GROUP_ID, HOST_CREDENTIALS_FILE } from "../../modules/dosya-background-upload";
import { DEFAULT_HOST_MAX_BYTES, HOST_DISABLED_CODE, HOST_UPLOAD_BASE_URL } from "./hostApi";
import { APP_GROUP_LEDGER_DIR, EXT_STATE_KEYS, openLedger, TOO_LARGE_FOR_HOST_CODE } from "./ledger";
import { livePhotoLedgerId, siblingName } from "./livePhoto";
import { MAX_BACKUP_ATTEMPTS } from "./orchestrator";
import { classifyOutcome } from "./transport/outcomes";

const MOBILE = join(__dirname, "../..");
const read = (path: string): string => readFileSync(join(MOBILE, path), "utf8");
const api = (path: string): string => read(`../api/src/${path}`);
const all = (text: string, re: RegExp): string[] => [...new Set([...text.matchAll(re)].map((m) => m[1]))].sort();

const ledger = extensionSource("UploadLedger.swift");
const request = extensionSource("UploadRequest.swift");
const outcome = extensionSource("UploadOutcome.swift");
const credentials = extensionSource("UploadCredentials.swift");
const NATIVE = "modules/dosya-background-upload";

describe("the ledger", () => {
  beforeAll(async () => {
    mockDb.current = memoryDatabase();
    await openLedger();
  });

  it("every statement of the extension runs on the tables the app creates", () => {
    const sql = extensionStatements();
    expect(Object.keys(sql).sort()).toEqual([
      "addPair", "handBack", "held", "isReady", "jobEnded", "lease", "markJob", "markPairChecked", "markUploaded", "release", "releaseAll", "renew", "setState", "state", "wait",
    ]);
    for (const statement of Object.values(sql).flat()) expect(() => mockDb.current!.db.prepare(statement)).not.toThrow();
    // Nothing is left out by the way they are looked up.
    expect(Object.values(sql).flat()).toHaveLength([...ledger.matchAll(/\brun\(\s*"/g)].length);
    // It finds the ledger ready, which it asks before anything else.
    expect(sql.isReady.map((q) => Object.values(mockDb.current!.db.prepare(q).get()!)[0])).toEqual([7, 1]);
  });

  it("uses the statuses, the owners and the code the app knows", () => {
    const text = Object.values(extensionStatements()).flat().join("\n");
    expect(all(text, /\bstatus (?:=|IN \() ?'(\w+)'/g)).toEqual(["pending", "uploaded"]);
    expect(all(text, /\blease_owner = '(\w+)'/g)).toEqual(["ext"]);
    expect(swiftConstant(ledger, "tooLargeCode")).toBe(TOO_LARGE_FOR_HOST_CODE);
    expect(ledger).toContain(`static let maxAttempts: Int64 = ${MAX_BACKUP_ATTEMPTS}\n`);
    expect(read("src/backup/ledger.ts")).toMatch(/type LeaseOwner = "app" \| "ext"/);
    expect(read("src/backup/ledger.ts")).toMatch(/type AssetStatus = .*"pending".*"uploaded"/);
  });

  it("is the same file in the same group, and its notes have the same keys", () => {
    expect(swiftConstant(ledger, "relativePath")).toBe(`${APP_GROUP_LEDGER_DIR}/backup.db`);
    expect(swiftConstant(read(`${NATIVE}/ios/PhotosUploadBridge.swift`), "appGroup")).toBe(APP_GROUP_ID);
    expect(extensionSource("PhotosUploadExtension.swift")).toContain(`"${APP_GROUP_ID}"`);
    expect(extensionSource("expo-target.config.js")).toContain(`"${APP_GROUP_ID}"`);
    const keys = /enum StateKey: String \{([\s\S]*?)\}/.exec(ledger)![1];
    const swift = [...keys.matchAll(/case (\w+)(?: = "(\w+)")?/g)].map((m) => m[2] ?? m[1]);
    expect(swift).toEqual(expect.arrayContaining(Object.values(EXT_STATE_KEYS)));
  });

  it("names the motion half of a Live Photo as the app does", () => {
    expect(livePhotoLedgerId("a")).toBe(`a${swiftConstant(request, "pairSuffix")}`);
    expect(siblingName("IMG_1.HEIC", "MOV")).toBe("IMG_1.MOV");
    expect(request).toContain('+ ".MOV"');
  });
});

describe("the credentials file", () => {
  it("is written and read at one path with one set of keys", () => {
    const writer = read(`${NATIVE}/ios/HostCredentialsFile.swift`);
    expect(swiftConstant(writer, "relativePath")).toBe(HOST_CREDENTIALS_FILE);
    expect(swiftConstant(credentials, "relativePath")).toBe(HOST_CREDENTIALS_FILE);
    const written = [...new Set([...all(writer, /"(\w+)": /g), ...all(writer, /json\["(\w+)"\]/g)])].sort();
    expect(all(credentials, /json\["(\w+)"\]/g)).toEqual(written);
    const typed = /export interface HostCredentials \{([\s\S]*?)\n\}/.exec(read(`${NATIVE}/index.ts`))![1];
    expect(all(typed, /^ {2}(\w+)\??:/gm)).toEqual(written);
    expect(all(read(`${NATIVE}/ios/PhotosUploadBridge.swift`).split("struct PhotosUploadOptionsRecord")[0], /@Field var (\w+)/g)).toEqual(written);
  });
});

describe("the upload host", () => {
  const config = api("lib/backup-host/config.ts");
  const answers = api("lib/backup-host/answers.ts");
  const server = api("lib/backup-host/request.ts") + api("lib/backup-host/receive.ts");

  it("is one address everywhere", () => {
    expect(swiftConstant(credentials, "allowedBaseUrl")).toBe(HOST_UPLOAD_BASE_URL);
    expect(extensionSource("Info.plist")).toMatch(new RegExp(`<key>BackgroundUploadURLBase</key>\\s*<string>${HOST_UPLOAD_BASE_URL}</string>`));
    expect(config).toContain(`BACKUP_HOST_BASE_URL = "${HOST_UPLOAD_BASE_URL}"`);
    expect(config).toContain(`BACKUP_HOST_UPLOAD_PATH = "${swiftConstant(request, "path")}"`);
    expect(request).toContain('httpMethod = "PUT"');
    expect(DEFAULT_HOST_MAX_BYTES).toBe(95 * 1024 * 1024);
    expect(config).toContain("DEFAULT_MAX_HOST_SINGLE_SHOT_BYTES = 95 * 1024 * 1024");
  });

  it("reads every header the extension sends, and no other", () => {
    const sent = all(request, /forHTTPHeaderField: "(X-Dosya-[\w-]+)"/g).map((h) => h.toLowerCase()).sort();
    const asked = all(server, /headers\.(?:get|has)\("(x-dosya-[\w-]+)"\)/g);
    expect(asked).toEqual(sent);
    expect(sent).toContain(/HOST_LEDGER_ROW_HEADER = "([\w-]+)"/.exec(answers)![1].toLowerCase());
  });

  it("a row the extension holds back gives a reason the app writes itself", () => {
    const reasons = [
      ...all(outcome, /reason: "(\w+)"/g),
      ...all(outcome, /case "(\w+)": return \.(?:pause|transient)\(reason: code/g),
    ].sort();
    expect(reasons).toEqual(["busy", "server_error", "storage_limit", "transport", "writes_paused"]);
    const app = [
      classifyOutcome({ source: "complete", code: "busy" }),
      classifyOutcome({ source: "put", httpStatus: 500 }),
      classifyOutcome({ source: "put", message: "The network connection was lost." }),
      classifyOutcome({ source: "init", code: "writes_paused" }),
    ];
    expect(app.map((o) => [o.verdict, o.reason])).toEqual([["wait", "busy"], ["wait", "server_error"], ["wait", "transport"], ["wait", "writes_paused"]]);
    // A full workspace stops the app's run as a whole; its rows never wait for it.
    expect(read("src/backup/transport/outcomes.ts")).toContain("storage_limit");
  });

  it("answers in headers the extension reads, with codes it knows", () => {
    const headers = all(outcome, /"(x-dosya-[\w-]+)"/g);
    const answered = all(answers, /export const HOST_\w+_HEADER = "(X-Dosya-[\w-]+)"/g).map((h) => h.toLowerCase());
    expect(answered).toEqual(expect.arrayContaining(headers));
    expect(headers).toHaveLength(3);
    const codes = all(/export type HostCode =([\s\S]*?);\n/.exec(answers)![1].replace(/\/\*\*[\s\S]*?\*\//g, ""), /"(\w+)"/g);
    const known = [swiftConstant(outcome, "hostToken"), swiftConstant(outcome, "hostDisabled"), ...all(outcome, /case "(\w+)": return/g)];
    expect(codes).toEqual(expect.arrayContaining(known));
    // The rest means "the app finds out", which is right for these only.
    expect(codes.filter((c) => !known.includes(c))).toEqual(["bad_request", "folder_not_found", "forbidden", "length_required", "locked", "too_large"]);
    expect(swiftConstant(outcome, "hostDisabled")).toBe(HOST_DISABLED_CODE);
  });
});
