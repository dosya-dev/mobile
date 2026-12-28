import { getAssetsBulk, isLedgerShared, leaseRows, releaseLeases, type LedgerRow } from "./ledger";

/**
 * The app's side of sharing the ledger with the photo library's upload
 * extension, which picks from the same pending rows in a process of its own.
 * Where the ledger is not shared (Android, an older binary) nobody else can
 * take a row, and nothing here writes anything. Android's worker does take
 * rows, but never while the app has the ledger open (openAtHome in ledger.ts).
 */

/** A lease outlives the window it was taken in by this much: an upload that is
 * already on its way may still finish then. */
const LEASE_GRACE_MS = 10 * 60_000;
/** How long a row is held by a run that has no end of its own. Taken again
 * when its upload starts (it may have waited in the queue for longer) and
 * while it is on its way, see leaseKeeper. */
const UNBOUNDED_LEASE_MS = 60 * 60_000;
/** How often an upload on its way extends its lease. */
const KEEP_EVERY_MS = 10 * 60_000;

/** `hardEndMs`: when the window closes for good; absent or infinite outside one. */
export function appLeaseUntil(hardEndMs?: number, now = Date.now()): number {
  return hardEndMs !== undefined && Number.isFinite(hardEndMs) ? Math.max(hardEndMs, now) + LEASE_GRACE_MS : now + UNBOUNDED_LEASE_MS;
}

/** Whether somebody other than the app has the row in hand: the extension, or
 * Android's worker. LEASED_ELSEWHERE in ledger.ts, for a row already read. */
export function heldElsewhere(row: Pick<LedgerRow, "status" | "lease_owner" | "lease_until">, now = Date.now()): boolean {
  return row.status === "pending" && (row.lease_owner ?? "app") !== "app" && (row.lease_until ?? 0) > now;
}

/** What an earlier process held died with it. Dropped once, before this one
 * takes its first row. */
let leftovers: Promise<unknown> | null = null;

/**
 * Takes the rows for the app and answers with the ids it may work on. Left out
 * is what the extension has in hand or has finished meanwhile. A row that is
 * not pending (a failed one about to be tried again) or does not exist yet
 * cannot be leased, and nobody else picks it either, so it is allowed.
 */
export async function claimForApp(workspaceId: string, localIds: string[], until: number): Promise<Set<string>> {
  const mine = new Set(localIds);
  if (localIds.length === 0 || !(await isLedgerShared())) return mine;
  await (leftovers ??= releaseLeases("app").catch(() => {}));
  const got = new Set(await leaseRows(workspaceId, localIds, "app", until));
  const rest = localIds.filter((id) => !got.has(id));
  if (rest.length === 0) return mine;
  const rows = await getAssetsBulk(workspaceId, rest);
  for (const id of rest) {
    const row = rows.get(id);
    if (row && (row.status === "uploaded" || row.status === "queued" || heldElsewhere(row))) mine.delete(id);
  }
  return mine;
}

/**
 * For one upload on its way: call it on progress, and the row stays the app's
 * for as long as bytes move. Never throws, and writes at most once in
 * KEEP_EVERY_MS.
 */
export function leaseKeeper(workspaceId: string, localId: string): () => void {
  let keptAt = Date.now();
  return () => {
    const now = Date.now();
    if (now - keptAt < KEEP_EVERY_MS) return;
    keptAt = now;
    void claimForApp(workspaceId, [localId], appLeaseUntil(undefined, now)).catch(() => {});
  };
}

/** Lets go of rows the app took and did not send. Never rejects: a lease that
 * stays runs out by itself. */
export async function releaseForApp(workspaceId: string, localIds: string[]): Promise<void> {
  try {
    if (localIds.length === 0 || !(await isLedgerShared())) return;
    await releaseLeases("app", { workspaceId, localIds });
  } catch {
    // See above.
  }
}

/** Test hook: a fresh process. */
export function __resetLeases(): void {
  leftovers = null;
}
