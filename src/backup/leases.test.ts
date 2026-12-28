import { DatabaseSync } from "node:sqlite";
import { memoryDatabase } from "./testing/memorySqlite";

const mockDb = { current: null as null | import("./testing/memorySqlite").MemoryDatabase };
const mockContainer = { path: "/group" as string | null };
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn(async () => mockDb.current) }));
jest.mock("expo-file-system/legacy", () => ({ getInfoAsync: jest.fn(async () => ({ exists: true })) }));
jest.mock("../../modules/dosya-background-upload", () => ({
  appGroupContainerPathSafe: () => mockContainer.path,
  photosUploadExtensionAvailableSafe: () => true,
  withLedgerAwake: async (statement: () => Promise<unknown>) => await statement(),
}));

const MIN = 60_000;
const db = new DatabaseSync(":memory:");
mockDb.current = memoryDatabase(db);

/** The ledger and the leases as a new process loads them. */
function boot() {
  let ledger!: typeof import("./ledger");
  let leases!: typeof import("./leases");
  jest.isolateModules(() => {
    ledger = jest.requireActual("./ledger");
    leases = jest.requireActual("./leases");
  });
  return { ledger, leases };
}
const at = (id: string) => db.prepare("SELECT status, lease_owner, lease_until FROM backup_assets WHERE local_id = ?").get(id) as { status: string; lease_owner: string | null; lease_until: number | null };
const set = (id: string, sql: string): void => { db.exec(`UPDATE backup_assets SET ${sql} WHERE local_id = '${id}'`); };

beforeEach(async () => {
  mockContainer.path = "/group";
  db.exec("DROP TABLE IF EXISTS backup_assets");
  const { ledger } = boot();
  await ledger.openLedger();
  await ledger.seedAssets("w1", ["free", "ext", "old", "done", "queued", "failed"].map((id, i) => ({ local_id: id, filename: `${id}.jpg`, created_at: i })));
  set("ext", `lease_owner = 'ext', lease_until = ${Date.now() + MIN}`);
  set("old", `lease_owner = 'ext', lease_until = ${Date.now() - 1}`);
  set("done", "status = 'uploaded'");
  set("queued", "status = 'queued'");
  set("failed", "status = 'error'");
});

it("takes what is free, and leaves what the extension holds or somebody has dealt with", async () => {
  const { leases } = boot();
  const until = leases.appLeaseUntil(Date.now() + MIN);
  const mine = await leases.claimForApp("w1", ["free", "ext", "old", "done", "queued", "failed", "unknown"], until);
  expect([...mine]).toEqual(["free", "old", "failed", "unknown"]);
  expect(at("free")).toEqual({ status: "pending", lease_owner: "app", lease_until: until });
  expect(at("ext").lease_owner).toBe("ext");
  await leases.releaseForApp("w1", ["free", "ext"]);
  expect(at("free").lease_owner).toBeNull();
  expect(at("ext").lease_owner).toBe("ext");
  expect(at("old").lease_owner).toBe("app");
});

it("drops what a process that died was holding, once, before its own first row", async () => {
  set("free", `lease_owner = 'app', lease_until = ${Date.now() + 60 * MIN}`);
  const { leases } = boot();
  await leases.claimForApp("w1", ["old"], Date.now() + MIN);
  expect(at("free").lease_owner).toBeNull();
  await leases.claimForApp("w1", ["free"], Date.now() + MIN);
  expect(at("old").lease_owner).toBe("app");
});

it("writes nothing where nobody else can reach the ledger", async () => {
  mockContainer.path = null;
  const { leases } = boot();
  expect([...(await leases.claimForApp("w1", ["free", "old"], Date.now() + MIN))]).toEqual(["free", "old"]);
  expect(at("free").lease_owner).toBeNull();
  await expect(leases.releaseForApp("w1", ["free"])).resolves.toBeUndefined();
});

it("ends ten minutes after the window, or an hour from now without one", () => {
  const { leases } = boot();
  expect(leases.appLeaseUntil(2_000, 1_000)).toBe(2_000 + 10 * MIN);
  expect(leases.appLeaseUntil(500, 1_000)).toBe(1_000 + 10 * MIN);
  expect(leases.appLeaseUntil(undefined, 1_000)).toBe(1_000 + 60 * MIN);
  expect(leases.appLeaseUntil(Number.POSITIVE_INFINITY, 1_000)).toBe(1_000 + 60 * MIN);
});

it("knows a row somebody else has in hand, whoever that is", () => {
  const { leases } = boot();
  const row = (status: "pending" | "uploaded", lease_owner: string | null, lease_until: number | null) => ({ status, lease_owner, lease_until }) as never;
  for (const owner of ["ext", "worker"]) {
    expect(leases.heldElsewhere(row("pending", owner, 11), 10)).toBe(true);
    expect(leases.heldElsewhere(row("pending", owner, 10), 10)).toBe(false);
    expect(leases.heldElsewhere(row("uploaded", owner, 11), 10)).toBe(false);
  }
  expect(leases.heldElsewhere(row("pending", "app", 11), 10)).toBe(false);
  expect(leases.heldElsewhere(row("pending", null, null), 10)).toBe(false);
});
