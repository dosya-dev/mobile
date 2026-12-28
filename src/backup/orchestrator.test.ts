jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("./ledger", () => {
  const rows = new Map<string, any>();
  const progress = new Map<string, any>();
  return {
    __rows: rows,
    __progress: progress,
    getScanProgress: jest.fn(async (ws: string) => progress.get(ws) ?? null),
    setScanProgress: jest.fn(async (ws: string, p: { cursor: string | null }) => {
      progress.set(ws, { workspace_id: ws, total: null, started_at: progress.get(ws)?.started_at ?? Date.now(), updated_at: Date.now(), cursor: p.cursor });
    }),
    clearScanProgress: jest.fn(async (ws: string) => { progress.delete(ws); }),
    listUnclassified: jest.fn(async () => [] as string[]),
    setClassified: jest.fn(async () => {}),
    openLedger: jest.fn(async () => {}),
    isLedgerShared: jest.fn(async () => false),
    leaseRows: jest.fn(async (_ws: string, ids: string[], owner: string, until: number) => ids.filter((id) => {
      const r = rows.get(id);
      if (!r || r.status !== "pending" || (r.lease_owner === "ext" && r.lease_until > Date.now())) return false;
      Object.assign(r, { lease_owner: owner, lease_until: until });
      return true;
    })),
    releaseLeases: jest.fn(async (owner: string, scope: { localIds?: string[] } = {}) => {
      for (const [id, r] of rows) if (r.lease_owner === owner && (!scope.localIds || scope.localIds.includes(id))) r.lease_owner = null;
      return 0;
    }),
    upsertAsset: jest.fn(async (a: any) => { if (!rows.has(a.local_id)) rows.set(a.local_id, { ...a, status: "pending", fingerprint: null, mp_session: null }); }),
    getAsset: jest.fn(async (_ws: string, id: string) => rows.get(id) ?? null),
    getAssetsBulk: jest.fn(async (_ws: string, ids: string[]) => {
      const out = new Map();
      for (const id of ids) if (rows.has(id)) out.set(id, rows.get(id));
      return out;
    }),
    setStatus: jest.fn(async (_ws: string, id: string, status: string, extra: any) => { const r = rows.get(id); if (r) Object.assign(r, { status, ...(extra?.fingerprint ? { fingerprint: extra.fingerprint } : {}), ...(extra?.remoteFileId ? { remote_file_id: extra.remoteFileId } : {}) }); }),
    setMpSession: jest.fn(async (_ws: string, id: string, json: string | null) => { const r = rows.get(id); if (r) r.mp_session = json; }),
    markPairChecked: jest.fn(async (_ws: string, id: string) => { const r = rows.get(id); if (r) r.pair_checked = 1; }),
    seedAssets: jest.fn(async (_ws: string, assets: any[]) => {
      for (const a of assets) if (!rows.has(a.local_id)) rows.set(a.local_id, { ...a, size: 0, status: "pending", fingerprint: null, mp_session: null });
    }),
    healPlatformErrors: jest.fn(async () => 0),
    retireExhausted: jest.fn(async () => 0),
    listOwed: jest.fn(async () => []),
    oldestOwedCreatedAt: jest.fn(async () => null),
    requeueToPending: jest.fn(async (_ws: string, id: string) => { const r = rows.get(id); if (r) r.status = "pending"; }),
    bumpAttempts: jest.fn(async () => {}),
  };
});
// The installed binary's version, which the once-per-version heal is keyed on.
jest.mock("expo-application", () => ({ nativeApplicationVersion: "1.2.4", nativeBuildVersion: "90" }));
// The background transport (iOS). Every pre-existing spec in this file runs
// with `backgroundTransportAvailable` false, i.e. the in-process engine.
jest.mock("./transport/backgroundTransport", () => ({
  backgroundTransportAvailable: jest.fn(() => false),
  queueNextBatch: jest.fn(async () => ({ queued: 0, deduped: 0, unreadable: 0, skippedLarge: 0, large: [], exhausted: true })),
  settleFinishedJobs: jest.fn(async () => ({ uploaded: 0, requeued: 0 })),
  cancelQueuedJobs: jest.fn(async () => {}),
  queuedJobCount: jest.fn(async () => 0),
  releaseStagedLarge: jest.fn(),
}));
// The native module behind the transport: the orchestrator only asks it to
// drop the staged copy of a large file it has finished with.
jest.mock("../../modules/dosya-background-upload", () => {
  const n = {
    stage: jest.fn(async () => ({ staged: [], failed: [] })),
    enqueue: jest.fn(async () => {}),
    pending: jest.fn(async () => [] as unknown[]),
    drain: jest.fn(async () => [] as unknown[]),
    cancel: jest.fn(async () => {}),
    stagingUsage: jest.fn(async () => ({ bytes: 0, files: 0 })),
    removeStaged: jest.fn(async () => {}),
    addListener: jest.fn(() => ({ remove() {} })),
  };
  return { __native: n, classifyAssetsSafe: jest.fn(async () => null), CLASSIFY_BATCH_SIZE: 50, backgroundUploadNative: () => n, STAGING_MAX_BYTES: 500 * 1024 * 1024, STAGING_MAX_FILES: 200, VIDEO_SLOT_MAX_FILES: 2, VIDEO_SLOT_MAX_BYTES: 2 * 1024 * 1024 * 1024 };
});
jest.mock("./scanner", () => ({
  scanAssets: jest.fn(async (onBatch: any) => {
    await onBatch([
      { id: "small_new", filename: "a.jpg", uri: "file://a", size: 100, createdAt: 1710000000, mediaType: "photo" },
      { id: "dup", filename: "b.jpg", uri: "file://b", size: 200, createdAt: 1710000000, mediaType: "photo" },
      { id: "big", filename: "v.mp4", uri: "file://v", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
    ]);
    return true;
  }),
  // Echo the light asset back with its (test-provided) uri + size - the real
  // resolveAsset materializes those from the media library just-in-time.
  resolveAsset: jest.fn(async (a: any) => ({ asset: a })),
}));
jest.mock("./fingerprint", () => ({ computeFingerprint: jest.fn(async (uri: string) => "fp:" + uri) }));
jest.mock("./watermark", () => ({
  getWatermark: jest.fn(async () => null),
  advanceWatermark: jest.fn(async () => {}),
  WATERMARK_OVERLAP_S: 3600,
  FULL_RECONCILE_AFTER_S: 86400,
}));
jest.mock("./api", () => ({ checkFingerprints: jest.fn(async () => ({ "fp:file://b": "existing_file_1" })), recordFingerprint: jest.fn(async () => {}) }));
jest.mock("./cleanup", () => ({
  queueDeleteAfterBackup: jest.fn(),
  flushDeleteAfterBackup: jest.fn(async () => 0),
  clearDeleteQueue: jest.fn(),
}));
jest.mock("./albumDefaults", () => ({ ensureAlbumDefaults: jest.fn(async () => {}) }));
jest.mock("./livePhoto", () => ({
  resolvePairedVideo: jest.fn(async () => null),
  livePhotoLedgerId: (id: string) => id + "#video",
}));
jest.mock("./foregroundService", () => ({
  startBackupService: jest.fn(),
  startBackupServiceSoon: jest.fn(),
  updateBackupService: jest.fn(),
  stopBackupService: jest.fn(),
}));
jest.mock("@/upload/resumable", () => ({ uploadResumable: jest.fn(async () => "file_big") }));
jest.mock("./folders", () => ({ resolveBackupFolder: jest.fn(async () => "backup_folder_1"), forgetFolderIfGone: jest.fn(async () => {}) }));
jest.mock("./completion", () => ({
  ensureBackupCompletionSubscribed: jest.fn(),
  registerBackupUpload: jest.fn(),
  backupLocalIdsInStore: jest.fn(() => new Set()),
  purgeBackupUploadRegistry: jest.fn(),
  releaseBackupUploads: jest.fn(),
  settleRunIfDrained: jest.fn(),
  whenCompletionsRecorded: jest.fn(async () => {}),
}));
// Named with a `mock` prefix: babel-plugin-jest-hoist only allows a
// jest.mock() factory to reference out-of-scope variables that are either
// pure literals or explicitly escape-hatched via a `mock`-prefixed name.
// Mirrors the real store's two readable fields, so specs can assert the phase
// the run ends in and stopBackup can read the workspace it was running for.
const mockRunState = { phase: "idle" as string, workspaceId: null as string | null };
const mockStartScan = jest.fn((_name: string | null, ws: string) => { mockRunState.phase = "scanning"; mockRunState.workspaceId = ws; });
const mockStartUpload = jest.fn(() => { mockRunState.phase = "uploading"; });
const mockIdle = jest.fn(() => { mockRunState.phase = "idle"; });
const mockSetLastUnreadable = jest.fn();
const mockSetBackgroundJobs = jest.fn();
jest.mock("./runState", () => ({
  useBackupRun: {
    getState: () => ({
      startScan: mockStartScan, startUpload: mockStartUpload, idle: mockIdle, setLastUnreadable: mockSetLastUnreadable,
      setBackgroundJobs: mockSetBackgroundJobs,
      phase: mockRunState.phase, workspaceId: mockRunState.workspaceId,
    }),
    setState: (patch: { phase?: string; workspaceId?: string | null }) => { Object.assign(mockRunState, patch); },
  },
}));
// Rest-param signature (not `()`) so the wrapper below can spread into it -
// TS rejects spreading a variadic array into a zero-arg function type.
const mockRecordRun = jest.fn(async (..._args: unknown[]) => {});
// Wrapped in a passthrough arrow (not referenced directly) so the factory
// doesn't capture mockRecordRun's value before its `const` initializer runs
// - see pickers.test.ts / runner.test.ts for the same mechanism.
jest.mock("./history", () => ({ recordBackupRun: (...args: unknown[]) => mockRecordRun(...args) }));
const mockEnqueue = jest.fn();
const mockPatch = jest.fn();
// Mutable, module-scoped so Fix 2's start-of-run filter (useUploadStore.setState)
// has real store state to operate on; reset before every test for isolation.
let mockItems: unknown[] = [];
type MockListener = (s: { items: unknown[] }, prev: { items: unknown[] }) => void;
const mockStoreListeners = new Set<MockListener>();
let mockBatchStartedAt: number | null = null;
beforeEach(() => {
  mockItems = [];
  mockBatchStartedAt = null;
  useUploadBlock.setState({ reason: null });
  // Filters default to the everything shape, so every pre-existing spec in this
  // file exercises exactly the behavior it did before filters existed.
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
});
jest.mock("@/upload/store", () => ({
  useUploadStore: {
    getState: () => ({
      enqueue: mockEnqueue,
      patch: mockPatch,
      foldSettledBk: () => {},
      resetSettledBk: () => {},
      setBatchStartedAt: (t: number | null) => { mockBatchStartedAt = t; },
      batchStartedAt: mockBatchStartedAt,
      items: mockItems,
    }),
    setState: (updater: (s: { items: unknown[] }) => { items: unknown[] }) => {
      const prev = { items: mockItems };
      mockItems = updater(prev).items;
      for (const fn of [...mockStoreListeners]) fn({ items: mockItems }, prev);
    },
    subscribe: (fn: MockListener) => {
      mockStoreListeners.add(fn);
      return () => mockStoreListeners.delete(fn);
    },
  },
}));
const mockHold = { reason: null as string | null };
const mockResetManualRunOverride = jest.fn();
jest.mock("@/upload/pacing", () => ({
  getBackupHold: () => mockHold.reason,
  resetManualRunOverride: () => mockResetManualRunOverride(),
}));
// The pump's drain, as the in-process watermark advance waits on it. Resolved
// at once unless a spec holds it.
const mockDrainPump = jest.fn(async (_deadlineMs: number) => {});
const mockSetBackupPumpDeadline = jest.fn();
const mockPastDeadline = { on: true };
jest.mock("@/upload/controller", () => ({
  startUploads: jest.fn(),
  // Mirrors the real FATAL_MARKERS classification, minus the module's heavier imports.
  isFatalUploadError: (msg: string) => /storage limit|not a member|upload permission|not available in this workspace/i.test(msg),
  drainPump: (deadlineMs: number) => mockDrainPump(deadlineMs),
  setBackupPumpDeadline: (ms: number | null) => mockSetBackupPumpDeadline(ms),
  isBackupPumpPastDeadline: () => mockPastDeadline.on,
}));

import { AppState, Platform } from "react-native";
import {
  runBackup, stopBackup, dropUnstartedBackupItems, __setLivePhotoBackfillLimit, __setHoldDeadline, __resetHealedVersion,
  BATTERY_HOLD_LOCAL_FILES,
} from "./orchestrator";
import { healPlatformErrors, bumpAttempts, listOwed, oldestOwedCreatedAt, requeueToPending } from "./ledger";
import { stopBackupService } from "./foregroundService";
import { purgeBackupUploadRegistry, whenCompletionsRecorded } from "./completion";
import { NoAnswerError } from "@/upload/uploadError";
import { resolveAsset } from "./scanner";
import { useBackupSettings, DEFAULT_BACKUP_SETTINGS } from "./settings";
import { DEFAULT_BACKUP_FILTERS } from "./filters";
import { flushDeleteAfterBackup } from "./cleanup";
import { ensureAlbumDefaults } from "./albumDefaults";
import { resolvePairedVideo } from "./livePhoto";
import { useUploadBlock } from "@/upload/uploadBlock";
import { setStatus, setMpSession, getAsset, upsertAsset as mockUpsertAsset, markPairChecked, seedAssets, setScanProgress, clearScanProgress, listUnclassified, setClassified } from "./ledger";
import { classifyAssetsSafe } from "../../modules/dosya-background-upload";
import { useBackupRun } from "./runState";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { scanAssets } from "./scanner";
import { checkFingerprints, recordFingerprint } from "./api";
import { computeFingerprint } from "./fingerprint";
import { forgetFolderIfGone, resolveBackupFolder } from "./folders";
import { uploadResumable } from "@/upload/resumable";
import { UploadCancelledError, UploadWindowClosedError } from "@/upload/cancel";
import { backupLocalIdsInStore } from "./completion";
import { getWatermark, advanceWatermark } from "./watermark";
import { ApiError } from "@/api";

describe("runBackup", () => {
  it("dedups, enqueues new small assets, and skips large ones", async () => {
    const res = await runBackup("w1", "Personal");

    expect(res.scanned).toBe(3);
    expect(res.deduped).toBe(1);        // "dup" matched an existing fingerprint
    expect(res.enqueued).toBe(1);       // "small_new"
    expect(res.largeUploaded).toBe(1);  // "big" video > 50MB uploaded via multipart
    expect(res.largeFailed).toBe(0);
    expect(uploadResumable).toHaveBeenCalledWith(
      expect.objectContaining({ name: "v.mp4" }),
      "w1",
      expect.any(Function),
      expect.objectContaining({ savedSession: null, onSession: expect.any(Function) }),
    );
    expect(recordFingerprint).toHaveBeenCalledWith("w1", "fp:file://v", "file_big");
    expect(setStatus).toHaveBeenCalledWith("w1", "big", "uploaded", expect.objectContaining({ remoteFileId: "file_big" }));
    // deduped asset marked uploaded (linked) without enqueue
    expect(setStatus).toHaveBeenCalledWith("w1", "dup", "uploaded", expect.objectContaining({ remoteFileId: "existing_file_1" }));
    expect(mockEnqueue).toHaveBeenCalledWith([expect.objectContaining({ name: "a.jpg", folderId: "backup_folder_1", workspaceId: "w1" })]);
    // Large (multipart) uploads now also appear in the dock (enqueued into the store) and are marked done.
    expect(mockEnqueue).toHaveBeenCalledWith([expect.objectContaining({ name: "v.mp4", status: "uploading" })]);
    expect(mockPatch).toHaveBeenCalledWith(expect.stringContaining("bk_big_"), { status: "done", progress: 1, fileId: "file_big" });
    // recordFingerprint is NOT called for freshly-enqueued uploads - that happens on upload completion in Phase 4b
    expect(recordFingerprint).not.toHaveBeenCalledWith("w1", "fp:file://a", expect.anything()); // new upload records on completion, not now

    // Orchestrator wiring: run-phase transitions and history recording.
    expect(mockStartScan).toHaveBeenCalledWith("Personal", "w1");
    expect(mockStartUpload).toHaveBeenCalled(); // enqueued > 0
    expect(mockRecordRun).toHaveBeenCalledTimes(1);
    expect(mockRecordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_name: "Personal",
        uploaded: res.enqueued + res.largeUploaded,
      }),
    );
  });
});

// A workspace's location is settled when it is created; the API ignores a
// region on an upload, and runBackup no longer has one to thread.
describe("runBackup - no per-upload location", () => {
  it("enqueues small files and hands large ones to the resumable path with no location on either", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "loc_small", filename: "r.jpg", uri: "file://r", size: 100, createdAt: 1710000000, mediaType: "photo" },
        { id: "loc_big", filename: "r.mp4", uri: "file://rbig", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
      ]);
      return true;
    });

    await runBackup("w1", "Personal");

    const enqueued = mockEnqueue.mock.calls.flatMap((c: any[]) => c[0]);
    expect(enqueued.map((i: any) => i.name)).toContain("r.jpg");
    for (const item of enqueued) expect(item).not.toHaveProperty("region");
    expect(uploadResumable).toHaveBeenCalledWith(
      expect.objectContaining({ name: "r.mp4" }),
      "w1",
      expect.any(Function),
      expect.anything(),
    );
    expect((uploadResumable as jest.Mock).mock.calls[0][0]).not.toHaveProperty("region");
  });
});

describe("runBackup - no-op run", () => {
  it("does not record a history row when the scan finds nothing new, but still flips the run phase to idle", async () => {
    // Nothing to scan at all - no assets enqueued, deduped, or uploaded, so
    // Fix 1's no-op guard (enqueued+deduped+largeUploaded+largeFailed === 0)
    // must suppress the history row entirely (hourly background runs /
    // debounced media-change events would otherwise flood Recent activity
    // with empty "nothing new" rows).
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([]);
      return true;
    });
    (checkFingerprints as jest.Mock).mockClear();
    const recordCallsBefore = mockRecordRun.mock.calls.length;

    const res = await runBackup("w1", "Personal");

    expect(res.enqueued).toBe(0);
    expect(res.deduped).toBe(0);
    expect(res.largeUploaded).toBe(0);
    expect(res.largeFailed).toBe(0);
    expect(checkFingerprints).not.toHaveBeenCalled(); // nothing fresh to fingerprint
    expect(mockRecordRun.mock.calls.length).toBe(recordCallsBefore); // no new history row
    expect(mockIdle).toHaveBeenCalled();
  });
});

describe("runBackup - a second run must not start on top of a live one", () => {
  // The media-change listener fires a gated run whenever the library changes -
  // including while a backup is already uploading. The second run called
  // startScan()/startBackupService() and then, finding nothing new to enqueue,
  // ended with idle() - which tore down the FIRST run's dataSync foreground
  // service. On a real device that cycled the service (and its notification)
  // every few seconds, repeatedly dropping the protection that keeps the
  // upload alive once the screen locks.
  it("returns an empty summary marked skipped, and leaves the running backup alone", async () => {
    let releaseFirst: (() => void) | null = null;
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      await onBatch([]);
      return true;
    });

    const first = runBackup("w1", "Personal");
    await new Promise((r) => setTimeout(r, 0)); // let the first run reach the scan
    (scanAssets as jest.Mock).mockClear();

    const second = await runBackup("w1", "Personal");

    expect(second.scanned).toBe(0);
    expect(second.enqueued).toBe(0);
    // A real run that finds nothing also reports zeros; the flag is how a
    // caller knows this pass never looked (and must not stamp "last run").
    expect(second.skipped).toBe(true);
    expect(scanAssets).not.toHaveBeenCalled(); // it never started a scan of its own

    releaseFirst!();
    const summary = await first;
    expect(summary.skipped).toBeUndefined();
  });

  it("allows the next run once the previous one has finished", async () => {
    await runBackup("w1", "Personal");
    (scanAssets as jest.Mock).mockClear();
    await runBackup("w1", "Personal");
    expect(scanAssets).toHaveBeenCalled();
  });
});

describe("runBackup - large upload failure", () => {
  it("marks the asset error, increments largeFailed, and KEEPS mp_session so the next run can resume the same session", async () => {
    // Isolated asset/id (distinct from the "big" one used above) so this
    // test doesn't depend on / interfere with the shared mock ledger rows
    // populated by the previous describe block.
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "big_fail", filename: "v2.mp4", uri: "file://v2", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
      ]);
      return true;
    });
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new Error("part 2 rejected"));

    const res = await runBackup("w1");

    expect(res.largeFailed).toBe(1);
    expect(res.largeUploaded).toBe(0);
    expect(setStatus).toHaveBeenCalledWith(
      "w1",
      "big_fail",
      "error",
      expect.objectContaining({ lastError: "part 2 rejected", incAttempts: true }),
    );
    const row = await getAsset("w1", "big_fail");
    expect(row?.status).toBe("error");
    // The whole point: mp_session must survive the failure so uploadResumable
    // reuses the SAME server-side session (via status_url) next runBackup,
    // instead of restarting from part 1 and leaking the old session.
    expect(setMpSession).not.toHaveBeenCalledWith("big_fail", null);
  });

  it("charges nothing for a connection that dropped part-way, and keeps the session", async () => {
    (setStatus as jest.Mock).mockClear();
    (setMpSession as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "big_wait", filename: "v3.mp4", uri: "file://v3", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" }]);
      return true;
    });
    // Our wording of a lost connection is translated; the kind of error is not.
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new NoAnswerError("Baglanti koptu", false));

    await runBackup("w1");

    expect(requeueToPending).toHaveBeenCalledWith("w1", "big_wait", "Baglanti koptu", { charge: false, reason: "no_answer", until: null, code: "no_answer" });
    expect(setStatus).not.toHaveBeenCalledWith("w1", "big_wait", "error", expect.anything());
    expect(setMpSession).not.toHaveBeenCalledWith("w1", "big_wait", null);
  });

  it("a refusal of the file itself does not block the workspace", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "big_type", filename: "v4.mp4", uri: "file://v4", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" }]);
      return true;
    });
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new Error("File type .mp4 is not allowed"));
    await runBackup("w1");
    expect(useUploadBlock.getState().reason).toBeNull();
    expect(setStatus).toHaveBeenCalledWith("w1", "big_type", "error", expect.objectContaining({ incAttempts: true }));
  });
});

describe("runBackup - attempts cap", () => {
  it("stops retrying an asset that has hit the attempts cap", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    // "small_new" (from the scanner mock) has permanently failed 5×.
    rows.set("small_new", {
      local_id: "small_new", filename: "a.jpg", size: 100, created_at: 1710000000,
      status: "error", attempts: 5, fingerprint: "fp:file://a", remote_file_id: null, mp_session: null,
    });
    const res = await runBackup("w1");
    expect(res.enqueued).toBe(0); // capped asset is skipped, not re-enqueued
  });
});

describe("runBackup - in-flight asset guard", () => {
  it("does not re-enqueue an asset that already has a live upload-store item", async () => {
    const callsBefore = mockEnqueue.mock.calls.length;
    (backupLocalIdsInStore as jest.Mock).mockReturnValueOnce(new Set(["small_new"]));

    const res = await runBackup("w1");

    // "small_new" is already mid-flight (live upload-store item) - it must
    // not be fingerprinted/enqueued/counted again.
    expect(res.enqueued).toBe(0);
    expect(mockEnqueue.mock.calls.length).toBe(callsBefore);
  });
});

describe("runBackup - a fatal (storage limit) error stops the run exactly there", () => {
  it("stops processing further scan batches once the upload block is set", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "batch1_a", filename: "b1.jpg", uri: "file://b1", size: 100, createdAt: 1710000000, mediaType: "photo" },
      ]);
      // Between batches a fatal upload error lands (what abortBatch does in pump).
      useUploadBlock.setState({ reason: "Storage limit reached." });
      await onBatch([
        { id: "batch2_a", filename: "b2.jpg", uri: "file://b2", size: 100, createdAt: 1710000000, mediaType: "photo" },
      ]);
      return true;
    });

    const res = await runBackup("w1");

    expect(res.enqueued).toBe(1); // batch 1 only
    expect(res.scanned).toBe(1); // batch 2 was never processed - no resolving/fingerprinting/enqueueing
  });

  it("breaks the large-file loop and sets the block on a storage-limit failure", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "L1", filename: "l1.mp4", uri: "file://l1", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
        { id: "L2", filename: "l2.mp4", uri: "file://l2", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
      ]);
      return true;
    });
    const resumableCallsBefore = (uploadResumable as jest.Mock).mock.calls.length;
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new Error("Storage limit reached for this workspace"));

    const res = await runBackup("w1");

    expect(res.largeFailed).toBe(1);
    expect(res.largeUploaded).toBe(0);
    // L2 must never be attempted - the loop stops at the fatal failure.
    expect((uploadResumable as jest.Mock).mock.calls.length).toBe(resumableCallsBefore + 1);
    // And the block is set so auto-backups stay paused.
    expect(useUploadBlock.getState().reason).toMatch(/storage limit/i);
  });

  it("does NOT set the block for a transient large-file failure (network)", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "T1", filename: "t1.mp4", uri: "file://t1", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
        { id: "T2", filename: "t2.mp4", uri: "file://t2", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
      ]);
      return true;
    });
    const resumableCallsBefore = (uploadResumable as jest.Mock).mock.calls.length;
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new Error("network dropped"));

    const res = await runBackup("w1");

    expect(res.largeFailed).toBe(1);
    expect(res.largeUploaded).toBe(1); // T2 still uploads - transient errors don't halt the run
    expect((uploadResumable as jest.Mock).mock.calls.length).toBe(resumableCallsBefore + 2);
    expect(useUploadBlock.getState().reason).toBeNull();
  });

  // The mobile platform switch being off (client.ts sees the 503 and throws
  // an ApiError with this code) ends the run, but unlike a storage-limit error
  // it must NOT set the upload block: that store is persisted, parks the
  // background task until someone taps retry by hand, and raises a "Backup
  // paused" notification. Maintenance ends on its own and the next scheduled
  // run is meant to pick straight back up. It is not this asset's failure
  // either - nothing may be counted or attempted against it.
  it("halts on a surface_disabled ApiError without blocking uploads or marking the asset failed", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "M1", filename: "m1.mp4", uri: "file://m1", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
        { id: "M2", filename: "m2.mp4", uri: "file://m2", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
      ]);
      return true;
    });
    const resumableCallsBefore = (uploadResumable as jest.Mock).mock.calls.length;
    const patchCallsBefore = mockPatch.mock.calls.length;
    (uploadResumable as jest.Mock).mockRejectedValueOnce(
      new ApiError("The mobile app is paused for maintenance.", 503, "surface_disabled"),
    );

    // The run resolves - a paused surface is not a failed backup.
    const res = await runBackup("w1");

    expect(res.largeFailed).toBe(0);
    expect(res.largeUploaded).toBe(0);
    // M2 must never be attempted - the loop stops at the halt, same as a fatal error.
    expect((uploadResumable as jest.Mock).mock.calls.length).toBe(resumableCallsBefore + 1);
    // No persistent upload block: the next scheduled run simply retries.
    expect(useUploadBlock.getState().reason).toBeNull();
    // The item is not shown as a failed upload either.
    expect(mockPatch.mock.calls.slice(patchCallsBefore)).toEqual([]);
    // And the asset itself is not marked failed - it stays "pending" (set just
    // before entering this loop), not "error", and never spent an attempt.
    expect((setStatus as jest.Mock).mock.calls).not.toContainEqual(
      expect.arrayContaining(["w1", "M1", "error", expect.anything()]),
    );
    expect(rows.get("M1")?.status).toBe("pending");
  });

  // checkFingerprints is the FIRST network call a real run makes (before any
  // upload is even attempted), so a surface_disabled ApiError there used to
  // reject runBackup() outright - callers reported "Backup failed" and the
  // background task kept retrying every ~15 minutes against a paused surface,
  // instead of the quiet halt the maintenance copy promises.
  it("resolves (does not reject) when the very first checkFingerprints call hits the maintenance gate", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "F1", filename: "f1.jpg", uri: "file://f1", size: 100, createdAt: 1710000000, mediaType: "photo" },
      ]);
      return true;
    });
    (checkFingerprints as jest.Mock).mockRejectedValueOnce(
      new ApiError("The mobile app is paused for maintenance.", 503, "surface_disabled"),
    );
    const enqueueCallsBefore = mockEnqueue.mock.calls.length;
    const resumableCallsBefore = (uploadResumable as jest.Mock).mock.calls.length;
    const setStatusCallsBefore = (setStatus as jest.Mock).mock.calls.length;

    // The promise resolves - this used to reject and surface as "Backup failed".
    const res = await runBackup("w1");

    expect(res.scanned).toBe(1);
    expect(res.enqueued).toBe(0);
    expect(res.deduped).toBe(0);
    // No upload of any kind was attempted - the batch never got past dedup.
    expect(mockEnqueue.mock.calls.length).toBe(enqueueCallsBefore);
    expect((uploadResumable as jest.Mock).mock.calls.length).toBe(resumableCallsBefore);
    // The run ends quietly: no persistent upload block, so the background task
    // is not parked until a manual tap and no "Backup paused" alert fires.
    expect(useUploadBlock.getState().reason).toBeNull();
    // The asset is not marked failed - no additional ledger write happened for
    // it beyond the "pending" upsert already made while materializing the file.
    expect((setStatus as jest.Mock).mock.calls.length).toBe(setStatusCallsBefore);
    expect(rows.get("F1")?.status).toBe("pending");
  });

  // A later batch must make no API call at all once the run has halted: the
  // guard at the top of onBatch sees the run-local flag, where before it saw
  // the upload block this path no longer sets.
  it("makes no further API calls in later batches after a maintenance halt", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "G1", filename: "g1.jpg", uri: "file://g1", size: 100, createdAt: 1710000000, mediaType: "photo" }]);
      await onBatch([{ id: "G2", filename: "g2.jpg", uri: "file://g2", size: 100, createdAt: 1710000000, mediaType: "photo" }]);
      return true;
    });
    (checkFingerprints as jest.Mock).mockRejectedValueOnce(
      new ApiError("The mobile app is paused for maintenance.", 503, "surface_disabled"),
    );
    const fpCallsBefore = (checkFingerprints as jest.Mock).mock.calls.length;
    const watermarkCallsBefore = (advanceWatermark as jest.Mock).mock.calls.length;

    const res = await runBackup("w1");

    // Batch two was handed to onBatch but returned at the guard - exactly one
    // checkFingerprints call (the one that hit the gate) was ever made.
    expect((checkFingerprints as jest.Mock).mock.calls.length).toBe(fpCallsBefore + 1);
    expect(res.enqueued).toBe(0);
    expect(useUploadBlock.getState().reason).toBeNull();
    // The watermark must not advance over assets a halted run never looked at.
    expect((advanceWatermark as jest.Mock).mock.calls.length).toBe(watermarkCallsBefore);
  });
});

describe("runBackup - drops settled bk_ items at run start", () => {
  it("removes previously-settled bk_ items (done/error) from the store, keeping non-bk_ items", async () => {
    mockItems = [
      { id: "bk_old_done", name: "old.jpg", uri: "x", size: 1, mime: "image/jpeg", folderId: null, workspaceId: "w1", status: "done", progress: 1 },
      { id: "bk_old_error", name: "old2.jpg", uri: "x", size: 1, mime: "image/jpeg", folderId: null, workspaceId: "w1", status: "error", progress: 0, error: "boom" },
      { id: "manual_1", name: "manual.jpg", uri: "x", size: 1, mime: "image/jpeg", folderId: null, workspaceId: "w1", status: "done", progress: 1 },
    ];

    await runBackup("w1");

    const ids = (mockItems as { id: string }[]).map((i) => i.id);
    expect(ids).not.toContain("bk_old_done");
    expect(ids).not.toContain("bk_old_error");
    expect(ids).toContain("manual_1");
    // Their completion bookkeeping is purged with them.
    const { purgeBackupUploadRegistry } = jest.requireMock("./completion");
    expect(purgeBackupUploadRegistry).toHaveBeenCalledWith(["bk_old_done", "bk_old_error"]);
  });
});

describe("manual stop latch", () => {
  it("stopBackup latches; clearManualStop re-arms", () => {
    const { stopBackup, isManuallyStopped, clearManualStop } = require("./orchestrator");
    expect(isManuallyStopped()).toBe(false);
    stopBackup();
    expect(isManuallyStopped()).toBe(true);
    clearManualStop();
    expect(isManuallyStopped()).toBe(false);
  });
});

describe("runBackup - queue backpressure (bounded RAM)", () => {
  it("waits for the live queue to drain below the ceiling before processing a batch", async () => {
    const { __setMaxLiveQueue } = require("./orchestrator");
    __setMaxLiveQueue(2);
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "wave_1", filename: "w.jpg", uri: "file://w", size: 100, createdAt: 1710000000, mediaType: "photo" },
      ]);
      return true;
    });
    // Queue already at the ceiling: two live bk_ uploads.
    mockItems = [
      { id: "bk_a", status: "queued" },
      { id: "bk_b", status: "uploading" },
    ];

    const run = runBackup("w1");
    await new Promise((r) => setTimeout(r, 700));
    // Still waiting - the batch has not been enqueued.
    expect(mockEnqueue.mock.calls.some((c) => c[0]?.[0]?.name === "w.jpg")).toBe(false);

    // Uploads settle -> room opens -> the batch flows.
    mockItems = [];
    await run;
    expect(mockEnqueue.mock.calls.some((c) => c[0]?.[0]?.name === "w.jpg")).toBe(true);
    __setMaxLiveQueue(120);
  });
});

describe("runBackup - incremental scanning (battery)", () => {
  const wm = jest.requireMock("./watermark");

  it("manual runs always full-scan and then advance the watermark with the newest asset", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    await runBackup("w1", "Personal");
    // Manual -> no watermark read, full scan (no createdAfter).
    expect(getWatermark).not.toHaveBeenCalled();
    expect((scanAssets as jest.Mock).mock.calls.at(-1)[1]).not.toHaveProperty("createdAfter");
    expect(advanceWatermark).toHaveBeenCalledWith("w1", 1710000000, expect.objectContaining({ fullScan: true }));
  });

  it("auto runs scan only past the watermark (minus overlap)", async () => {
    (wm.getWatermark as jest.Mock).mockResolvedValueOnce({
      newestCreatedAt: 1710000000,
      lastFullScanAt: Math.floor(Date.now() / 1000) - 60, // reconcile not due
    });
    await runBackup("w1", undefined, { auto: true });
    expect((scanAssets as jest.Mock).mock.calls.at(-1)[1]).toMatchObject({ createdAfter: 1710000000 - 3600 });
    expect(advanceWatermark).toHaveBeenCalledWith("w1", expect.any(Number), expect.objectContaining({ fullScan: false }));
  });

  it("auto runs full-reconcile when the last full scan is stale", async () => {
    (wm.getWatermark as jest.Mock).mockResolvedValueOnce({
      newestCreatedAt: 1710000000,
      lastFullScanAt: Math.floor(Date.now() / 1000) - 90_000, // > 24h
    });
    await runBackup("w1", undefined, { auto: true });
    expect((scanAssets as jest.Mock).mock.calls.at(-1)[1]).not.toHaveProperty("createdAfter");
    expect(advanceWatermark).toHaveBeenCalledWith("w1", expect.any(Number), expect.objectContaining({ fullScan: true }));
  });

  it("targeted runs process the given assets with no scan at all", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    const scanCalls = (scanAssets as jest.Mock).mock.calls.length;
    const res = await runBackup("w1", undefined, {
      auto: true,
      targetedAssets: [{ id: "shot_1", filename: "s.jpg", createdAt: 1710000123, modifiedAt: 1710000123, mediaType: "photo" }],
    });
    expect((scanAssets as jest.Mock).mock.calls.length).toBe(scanCalls); // untouched
    expect(res.scanned).toBe(1);
    expect(mockEnqueue.mock.calls.some((c) => c[0]?.[0]?.name === "s.jpg")).toBe(true);
    expect(advanceWatermark).toHaveBeenCalledWith("w1", 1710000123, expect.objectContaining({ fullScan: false }));
  });

  it("does not advance the watermark when the scan did not complete (no permission)", async () => {
    (scanAssets as jest.Mock).mockResolvedValueOnce(false);
    (advanceWatermark as jest.Mock).mockClear();
    await runBackup("w1");
    expect(advanceWatermark).not.toHaveBeenCalled();
  });
});

describe("runBackup - unreadable (iCloud) assets are counted, never silent", () => {
  it("counts assets that fail to materialize and publishes the count", async () => {
    const rows = (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
    rows.clear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([
        { id: "icloud_1", filename: "c.jpg", uri: "file://c", size: 100, createdAt: 1710000000, mediaType: "photo" },
        { id: "ok_1", filename: "d.jpg", uri: "file://d", size: 100, createdAt: 1710000000, mediaType: "photo" },
      ]);
      return true;
    });
    const { resolveAsset } = jest.requireMock("./scanner");
    (resolveAsset as jest.Mock)
      .mockImplementationOnce(async () => ({ asset: null, reason: "unreadable" })) // icloud_1 won't download
      .mockImplementationOnce(async (a: unknown) => ({ asset: a }));

    const res = await runBackup("w1");
    expect(res.unreadable).toBe(1);
    expect(res.enqueued).toBe(1);
    expect(mockSetLastUnreadable).toHaveBeenCalledWith(1);
  });
});

describe("runBackup - selection model", () => {
  const rowsOf = () => (jest.requireMock("./ledger") as any).__rows as Map<string, any>;

  const scanOne = (asset: Record<string, unknown>) => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([asset]);
      return true;
    });
  };

  // This file deliberately does not clearAllMocks globally (several specs assert
  // across a whole run), so the counters used below are cleared here instead.
  beforeEach(() => {
    rowsOf().clear();
    (mockEnqueue as jest.Mock).mockClear();
    (flushDeleteAfterBackup as jest.Mock).mockClear();
  });

  it("threads the user's filters into the scan", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, mediaTypes: ["photo"] } },
    });
    scanOne({ id: "f1", filename: "a.jpg", uri: "file://a", size: 10, createdAt: 1710000000, mediaType: "photo" });
    await runBackup("w1");
    expect(scanAssets).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ filters: expect.objectContaining({ mediaTypes: ["photo"] }) }),
    );
  });

  it("resolves platform album defaults before the first scan", async () => {
    scanOne({ id: "f2", filename: "a.jpg", uri: "file://a", size: 10, createdAt: 1710000000, mediaType: "photo" });
    await runBackup("w1");
    expect(ensureAlbumDefaults).toHaveBeenCalled();
  });

  it("marks assets over the size cap as skipped_large instead of uploading them", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, maxBytes: 1_000 } },
    });
    scanOne({ id: "toobig", filename: "big.mp4", uri: "file://big", size: 5_000, createdAt: 1710000000, mediaType: "video" });
    const res = await runBackup("w1");
    expect(res.skippedLarge).toBe(1);
    expect(res.enqueued).toBe(0);
    expect(res.largeUploaded).toBe(0);
    // skipped_large has been in the ledger schema since day one and nothing
    // ever wrote it until now.
    expect(setStatus).toHaveBeenCalledWith("w1", "toobig", "skipped_large", expect.any(Object));
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("does not re-attempt a size-capped asset on the next run", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, maxBytes: 1_000 } },
    });
    const asset = { id: "toobig2", filename: "big.mp4", uri: "file://big", size: 5_000, createdAt: 1710000000, mediaType: "video" };
    scanOne(asset);
    await runBackup("w1");
    (mockEnqueue as jest.Mock).mockClear();
    scanOne(asset);
    const second = await runBackup("w1");
    // Already skipped_large in the ledger - the scan drops it before touching
    // the file, so no iCloud original is re-downloaded either.
    expect(second.skippedLarge).toBe(0);
    expect(second.enqueued).toBe(0);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("uploads a file exactly on the cap", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, maxBytes: 1_000 } },
    });
    scanOne({ id: "exact", filename: "a.jpg", uri: "file://a", size: 1_000, createdAt: 1710000000, mediaType: "photo" });
    const res = await runBackup("w1");
    expect(res.skippedLarge).toBe(0);
    expect(res.enqueued).toBe(1);
  });

  it("reports the skipped-large count in the run history", async () => {
    useBackupSettings.setState({
      settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, maxBytes: 1_000 } },
    });
    scanOne({ id: "toobig3", filename: "big.mp4", uri: "file://big", size: 5_000, createdAt: 1710000000, mediaType: "video" });
    await runBackup("w1", "Personal");
    // Previously hardcoded to 0 with a comment explaining there was nothing to
    // attribute, because nothing ever produced the number.
    expect(mockRecordRun).toHaveBeenCalledWith(expect.objectContaining({ skipped_large: 1 }));
  });
});

describe("runBackup - real MIME types", () => {
  const scanOne = (asset: Record<string, unknown>) => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([asset]);
      return true;
    });
  };

  beforeEach(() => ((jest.requireMock("./ledger") as any).__rows as Map<string, any>).clear());

  it("sends image/heic for a HEIC still, not the hardcoded image/jpeg", async () => {
    scanOne({ id: "heic", filename: "IMG_1.HEIC", uri: "file://h", size: 10, createdAt: 1710000000, mediaType: "photo" });
    await runBackup("w1");
    expect(mockEnqueue).toHaveBeenCalledWith([expect.objectContaining({ mime: "image/heic" })]);
  });

  it("sends video/quicktime for a MOV, not the hardcoded video/mp4", async () => {
    scanOne({ id: "mov", filename: "IMG_2.MOV", uri: "file://m", size: 10, createdAt: 1710000000, mediaType: "video" });
    await runBackup("w1");
    expect(mockEnqueue).toHaveBeenCalledWith([expect.objectContaining({ mime: "video/quicktime" })]);
  });

  it("types large multipart uploads from the filename too", async () => {
    scanOne({ id: "bigmov", filename: "IMG_3.MOV", uri: "file://bm", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" });
    await runBackup("w1");
    expect(mockEnqueue).toHaveBeenCalledWith([expect.objectContaining({ name: "IMG_3.MOV", mime: "video/quicktime" })]);
  });
});

describe("runBackup - batched delete-after-backup", () => {
  /** AppState.currentState is a plain property on the mocked module. */
  const setAppState = (state: string) => {
    Object.defineProperty(AppState, "currentState", { value: state, configurable: true, writable: true });
  };

  afterEach(() => setAppState("active"));

  it("flushes the delete queue once, at the end of the run", async () => {
    setAppState("active");
    (flushDeleteAfterBackup as jest.Mock).mockClear();
    await runBackup("w1");
    // One prompt per run, not one per photo.
    expect(flushDeleteAfterBackup).toHaveBeenCalledTimes(1);
  });

  /**
   * The flush raises an OS confirmation dialog. A background relaunch - the
   * hourly task, or the few seconds iOS gives the app when an upload finishes -
   * has nobody to answer it, so the call sits there until the OS kills the
   * process, taking the rest of the settle chain with it. The queue is module
   * state and survives, so the next foreground run offers the lot in one
   * prompt.
   */
  it("does not raise the delete prompt on a run that nobody is looking at", async () => {
    for (const state of ["background", "inactive"]) {
      setAppState(state);
      (flushDeleteAfterBackup as jest.Mock).mockClear();
      await runBackup("w1");
      expect(flushDeleteAfterBackup).not.toHaveBeenCalled();
    }
  });
});

describe("runBackup - Live Photos", () => {
  const scanOne = (asset: Record<string, unknown>) => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([asset]);
      return true;
    });
  };
  const still = { id: "lp1", filename: "IMG_1.HEIC", uri: "file://lp1", size: 10, createdAt: 1710000000, mediaType: "photo" };

  beforeEach(() => {
    ((jest.requireMock("./ledger") as any).__rows as Map<string, any>).clear();
    (mockEnqueue as jest.Mock).mockClear();
    // This file has no global clearAllMocks (several specs assert across a
    // whole run), so per-spec counters are reset here.
    (resolvePairedVideo as jest.Mock).mockClear();
    (resolvePairedVideo as jest.Mock).mockResolvedValue(null);
    (mockUpsertAsset as jest.Mock).mockClear();
  });

  it("uploads the paired video alongside the still", async () => {
    (resolvePairedVideo as jest.Mock).mockResolvedValue({ uri: "file://lp1.mov", size: 2400, name: "IMG_1.MOV" });
    scanOne(still);
    const res = await runBackup("w1");
    const names = (mockEnqueue as jest.Mock).mock.calls.flat(2).map((i: any) => i.name);
    expect(names).toContain("IMG_1.HEIC");
    expect(names).toContain("IMG_1.MOV");
    expect(res.enqueued).toBe(2);
  });

  it("gives the paired video its own ledger row so it dedupes like any asset", async () => {
    (resolvePairedVideo as jest.Mock).mockResolvedValue({ uri: "file://lp1.mov", size: 2400, name: "IMG_1.MOV" });
    scanOne(still);
    await runBackup("w1");
    expect(mockUpsertAsset).toHaveBeenCalledWith(expect.objectContaining({ local_id: "lp1#video" }));
  });

  it("types the sibling as QuickTime", async () => {
    (resolvePairedVideo as jest.Mock).mockResolvedValue({ uri: "file://lp1.mov", size: 2400, name: "IMG_1.MOV" });
    scanOne(still);
    await runBackup("w1");
    const items = (mockEnqueue as jest.Mock).mock.calls.flat(2) as any[];
    expect(items.find((i) => i.name === "IMG_1.MOV")?.mime).toBe("video/quicktime");
  });

  it("adds nothing for an ordinary photo", async () => {
    scanOne({ ...still, id: "plain", filename: "IMG_2.HEIC" });
    const res = await runBackup("w1");
    expect(res.enqueued).toBe(1);
    expect(mockUpsertAsset).not.toHaveBeenCalledWith(expect.objectContaining({ local_id: "plain#video" }));
  });

  it("never asks about videos", async () => {
    scanOne({ id: "vid", filename: "V.mp4", uri: "file://v", size: 10, createdAt: 1710000000, mediaType: "video" });
    await runBackup("w1");
    expect(resolvePairedVideo).not.toHaveBeenCalled();
  });
});

describe("runBackup - Live Photo backfill for stills uploaded before pairing existed", () => {
  const rows = () => (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
  const scanThese = (assets: Record<string, unknown>[]) => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch(assets);
      return true;
    });
  };
  const uploadedStill = (id: string, extra: Record<string, unknown> = {}) => {
    rows().set(id, {
      workspace_id: "w1", local_id: id, filename: `${id}.HEIC`, size: 10, created_at: 1710000000,
      status: "uploaded", fingerprint: `fp:${id}`, remote_file_id: `file_${id}`, mp_session: null, pair_checked: 0, ...extra,
    });
    return { id, filename: `${id}.HEIC`, uri: `file://${id}`, size: 10, createdAt: 1710000000, mediaType: "photo" };
  };

  beforeEach(() => {
    rows().clear();
    (mockEnqueue as jest.Mock).mockClear();
    (mockUpsertAsset as jest.Mock).mockClear();
    (markPairChecked as jest.Mock).mockClear();
    (resolvePairedVideo as jest.Mock).mockClear();
    (resolvePairedVideo as jest.Mock).mockResolvedValue(null);
    __setLivePhotoBackfillLimit(25);
  });

  it("schedules the paired video for an uploaded still that has no #video row, without re-uploading the still", async () => {
    const still = uploadedStill("old1");
    (resolvePairedVideo as jest.Mock).mockResolvedValue({ uri: "file://old1.mov", size: 2400, name: "old1.MOV" });
    scanThese([still]);

    const res = await runBackup("w1");

    expect(resolvePairedVideo).toHaveBeenCalledWith({ id: "old1", uri: "file://old1", filename: "old1.HEIC" });
    expect(mockUpsertAsset).toHaveBeenCalledWith(expect.objectContaining({ local_id: "old1#video", filename: "old1.MOV", size: 2400 }));
    const items = (mockEnqueue as jest.Mock).mock.calls.flat(2) as any[];
    expect(items.map((i) => i.name)).toEqual(["old1.MOV"]);
    expect(items[0]).toMatchObject({ mime: "video/quicktime", folderId: "backup_folder_1", workspaceId: "w1", sourceCreatedAt: 1710000000 });
    expect(res.enqueued).toBe(1);
    expect(markPairChecked).toHaveBeenCalledWith("w1", "old1");
  });

  it("marks an ordinary uploaded still as checked so it is never probed again", async () => {
    scanThese([uploadedStill("plain_old")]);
    await runBackup("w1");
    expect(resolvePairedVideo).toHaveBeenCalledTimes(1);
    expect(markPairChecked).toHaveBeenCalledWith("w1", "plain_old");
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("leaves alone stills already checked, stills whose pair row exists, and videos", async () => {
    const checked = uploadedStill("checked", { pair_checked: 1 });
    const paired = uploadedStill("paired");
    rows().set("paired#video", { workspace_id: "w1", local_id: "paired#video", status: "uploaded", pair_checked: 0 });
    rows().set("vid", { workspace_id: "w1", local_id: "vid", status: "uploaded", pair_checked: 0 });
    scanThese([checked, paired, { id: "vid", filename: "vid.MOV", uri: "file://vid", size: 10, createdAt: 1710000000, mediaType: "video" }]);
    await runBackup("w1");
    expect(resolvePairedVideo).not.toHaveBeenCalled();
    expect(markPairChecked).not.toHaveBeenCalled();
  });

  it("bounds the backfill per run so a large library is worked through gradually", async () => {
    __setLivePhotoBackfillLimit(2);
    (resolvePairedVideo as jest.Mock).mockImplementation(async (a: { id: string }) => ({ uri: `file://${a.id}.mov`, size: 100, name: `${a.id}.MOV` }));
    scanThese([uploadedStill("b1"), uploadedStill("b2"), uploadedStill("b3"), uploadedStill("b4")]);
    const res = await runBackup("w1");
    expect(resolvePairedVideo).toHaveBeenCalledTimes(2);
    expect(res.enqueued).toBe(2);
    // The two left over were not marked, so the next run picks them up.
    expect(markPairChecked).toHaveBeenCalledTimes(2);
  });

  it("marks the still checked when it uploads through the normal path", async () => {
    rows().clear();
    scanThese([{ id: "fresh", filename: "fresh.HEIC", uri: "file://fresh", size: 10, createdAt: 1710000000, mediaType: "photo" }]);
    await runBackup("w1");
    expect(markPairChecked).toHaveBeenCalledWith("w1", "fresh");
  });

  it("on Android, resolves the already-uploaded still's uri before probing it for a pair", async () => {
    const originalOS = Platform.OS;
    (Platform as unknown as { OS: string }).OS = "android";
    try {
      // The real batch item for an already-uploaded still is a bare
      // ScannedAsset - no uri. Only resolveAsset() materializes one.
      rows().set("droid1", {
        workspace_id: "w1", local_id: "droid1", filename: "droid1.jpg", size: 10, created_at: 1710000000,
        status: "uploaded", fingerprint: "fp:droid1", remote_file_id: "file_droid1", mp_session: null, pair_checked: 0,
      });
      const scanned = { id: "droid1", filename: "droid1.jpg", createdAt: 1710000000, modifiedAt: 0, mediaType: "photo" };
      scanThese([scanned]);
      (resolveAsset as jest.Mock).mockResolvedValueOnce({ asset: { ...scanned, uri: "file://droid1-real", size: 10 } });
      // Once, not persistently - the mock's baseline (set in this describe's
      // beforeEach) must be back in place for describes that run after this one.
      (resolvePairedVideo as jest.Mock).mockResolvedValueOnce({ uri: "file://droid1.mp4", size: 100, name: "droid1.MP4" });

      await runBackup("w1");

      expect(resolveAsset).toHaveBeenCalledWith(scanned);
      expect(resolvePairedVideo).toHaveBeenCalledWith({ id: "droid1", uri: "file://droid1-real", filename: "droid1.jpg" });
    } finally {
      (Platform as unknown as { OS: string }).OS = originalOS;
    }
  });

  it("on Android, a resolveAsset failure during the probe still marks the still checked and enqueues nothing", async () => {
    const originalOS = Platform.OS;
    (Platform as unknown as { OS: string }).OS = "android";
    try {
      rows().set("droid2", {
        workspace_id: "w1", local_id: "droid2", filename: "droid2.jpg", size: 10, created_at: 1710000000,
        status: "uploaded", fingerprint: "fp:droid2", remote_file_id: "file_droid2", mp_session: null, pair_checked: 0,
      });
      const scanned = { id: "droid2", filename: "droid2.jpg", createdAt: 1710000000, modifiedAt: 0, mediaType: "photo" };
      scanThese([scanned]);
      // The still can't be materialized this run (iCloud-equivalent failure on
      // Android: unreadable / not yet downloaded) - there is no uri to probe with.
      (resolveAsset as jest.Mock).mockResolvedValueOnce({ asset: null, reason: "unreadable" });

      const res = await runBackup("w1");

      expect(resolveAsset).toHaveBeenCalledWith(scanned);
      expect(resolvePairedVideo).toHaveBeenCalledWith({ id: "droid2", uri: undefined, filename: "droid2.jpg" });
      expect(mockEnqueue).not.toHaveBeenCalled();
      expect(res.enqueued).toBe(0);
      expect(markPairChecked).toHaveBeenCalledWith("w1", "droid2");
    } finally {
      (Platform as unknown as { OS: string }).OS = originalOS;
    }
  });
});

describe("runBackup - policy hold mid-run", () => {
  afterEach(() => { mockHold.reason = null; });

  it("does not materialize or enqueue anything while the run is waiting for Wi-Fi, and continues once it returns", async () => {
    ((jest.requireMock("./ledger") as any).__rows as Map<string, any>).clear();
    (mockEnqueue as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "held", filename: "h.jpg", uri: "file://h", size: 100, createdAt: 1710000000, mediaType: "photo" }]);
      return true;
    });
    mockHold.reason = "waiting for Wi-Fi";

    const run = runBackup("w1");
    await new Promise((r) => setTimeout(r, 1200)); // two backpressure ticks
    // Nothing was downloaded from iCloud or handed to the uploader over cellular.
    expect(resolveAsset).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();

    mockHold.reason = null;
    const res = await run;
    expect(resolveAsset).toHaveBeenCalledTimes(1);
    expect(res.enqueued).toBe(1);
  });
});

describe("runBackup - a hold that never lifts", () => {
  afterEach(() => { mockHold.reason = null; __setHoldDeadline(null); });

  /**
   * Going offline or unplugging mid-run used to park waitForQueueRoom forever,
   * so runBackup never resolved: on Android the foreground service stayed up
   * and a headless background run hung until the OS killed it.
   */
  it("ends the run once the hold outlasts the deadline, leaving the work for the next run", async () => {
    ((jest.requireMock("./ledger") as any).__rows as Map<string, any>).clear();
    (mockEnqueue as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockClear();
    (advanceWatermark as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "stuck", filename: "s.jpg", uri: "file://s", size: 100, createdAt: 1710000000, mediaType: "photo" }]);
      return true;
    });
    mockHold.reason = "offline";
    __setHoldDeadline(50);

    const res = await runBackup("w1");

    expect(res.enqueued).toBe(0);
    expect(resolveAsset).not.toHaveBeenCalled(); // nothing materialized over the wrong network
    expect(mockEnqueue).not.toHaveBeenCalled();
    // The scan did not really finish, so the incremental watermark must not
    // move - the next run has to see these assets again.
    expect(advanceWatermark).not.toHaveBeenCalled();
    expect(mockIdle).toHaveBeenCalled();
  });

  /**
   * A bounded window (the Android worker's budget) closing under a held run:
   * the run ends AT the deadline, not after the five-minute hold timeout.
   * The rows stay pending and nothing is charged to them.
   */
  it("ends at the caller's deadline with the rows pending and no attempts charged", async () => {
    ((jest.requireMock("./ledger") as any).__rows as Map<string, any>).clear();
    (mockEnqueue as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockClear();
    (advanceWatermark as jest.Mock).mockClear();
    (setStatus as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "late", filename: "l.jpg", uri: "file://l", size: 100, createdAt: 1710000000, mediaType: "photo" }]);
      return true;
    });
    mockHold.reason = "waiting for charger";
    __setHoldDeadline(60_000); // the hold alone would park the run for a minute

    const started = Date.now();
    const res = await runBackup("w1", undefined, { auto: true, deadlineMs: started + 150 });

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(res.enqueued).toBe(0);
    expect(resolveAsset).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    // Nothing was tried, so nothing is charged: no error status, no attempt.
    expect((setStatus as jest.Mock).mock.calls.some((c) => c[2] === "error")).toBe(false);
    expect(advanceWatermark).not.toHaveBeenCalled();
    expect(mockIdle).toHaveBeenCalled();
    // The pump was told the window too, so it starts no backup item past it.
    expect(mockSetBackupPumpDeadline).toHaveBeenCalledWith(started + 150);
  });
});

describe("runBackup - a thrown scan still ends the run cleanly", () => {
  it("idles the run state and stops the service, then rethrows", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async () => { throw new Error("library unavailable"); });
    mockIdle.mockClear();
    (stopBackupService as jest.Mock).mockClear();

    await expect(runBackup("w1")).rejects.toThrow("library unavailable");

    // "Backing up" used to stay on the screen, and the Android notification up,
    // until the next run took them down.
    expect(mockIdle).toHaveBeenCalled();
    expect(stopBackupService).toHaveBeenCalled();
  });
});

describe("runBackup - the in-process watermark waits for the pump", () => {
  beforeEach(() => {
    (advanceWatermark as jest.Mock).mockClear();
    mockDrainPump.mockReset();
    mockDrainPump.mockResolvedValue(undefined);
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "wm", filename: "w.jpg", uri: "file://w", size: 100, createdAt: 1710009999, mediaType: "photo" }]);
      return true;
    });
  });

  it("does not advance while the pump still holds this run's items, and advances once they drain", async () => {
    // The item the scan enqueues is still queued when the scan ends (the mock
    // enqueue does not add to the store, so put one there by hand).
    mockItems = [{ id: "bk_wm_1", status: "queued" }];
    let release!: () => void;
    mockDrainPump.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));

    await runBackup("w1", "Personal");
    expect(advanceWatermark).not.toHaveBeenCalled();

    // The pump drains: now every row the scan planned has been handled.
    mockItems = [];
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(advanceWatermark).toHaveBeenCalledWith("w1", 1710009999, expect.objectContaining({ fullScan: true }));
  });

  it("does not advance when the window closed and the queue was emptied by hand", async () => {
    mockItems = [{ id: "bk_wm_1", status: "queued" }];
    let release!: () => void;
    mockDrainPump.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));

    await runBackup("w1", "Personal");
    // The deadline: the unstarted item goes back to the ledger, uncharged.
    expect(dropUnstartedBackupItems()).toBe(1);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(advanceWatermark).not.toHaveBeenCalled();
  });
});

describe("runBackup - the watermark never passes a row that is still owed", () => {
  it("stops just before the oldest failed or pending row, once the last completions are written", async () => {
    (advanceWatermark as jest.Mock).mockClear();
    const order: string[] = [];
    (whenCompletionsRecorded as jest.Mock).mockImplementationOnce(async () => { order.push("recorded"); });
    (oldestOwedCreatedAt as jest.Mock).mockImplementationOnce(async () => { order.push("read"); return 1710000500; });
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "owed", filename: "w.jpg", uri: "file://w", size: 100, createdAt: 1710009999, mediaType: "photo" }]);
      return true;
    });
    await runBackup("w1", "Personal");
    expect(order).toEqual(["recorded", "read"]);
    expect(oldestOwedCreatedAt).toHaveBeenLastCalledWith("w1", 1710009999, 5);
    expect(advanceWatermark).toHaveBeenCalledWith("w1", 1710000499, expect.anything());
  });
});

describe("runBackup - an incremental in-process run starts from the ledger", () => {
  const wm = { newestCreatedAt: 1710000000, lastFullScanAt: Math.floor(Date.now() / 1000) };
  const owedRow = (local_id: string, filename: string, extra: object = {}) => ({ workspace_id: "w1", local_id, filename, created_at: 1500000000, attempts: 1, status: "pending", ...extra });
  const rows = (jest.requireMock("./ledger") as { __rows: Map<string, unknown> }).__rows;
  beforeEach(() => {
    rows.clear();
    mockEnqueue.mockClear();
    (bumpAttempts as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    (getWatermark as jest.Mock).mockResolvedValueOnce(wm);
  });
  const enqueued = () => mockEnqueue.mock.calls.flatMap((c) => c[0] as { name: string }[]).map((i) => i.name);

  it("sends what an earlier window left, however old its capture date, and reads it once", async () => {
    const r = owedRow("old", "old.jpg");
    rows.set("old", r);
    (listOwed as jest.Mock).mockResolvedValueOnce([r]);
    (scanAssets as jest.Mock).mockReset();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "old", filename: "old.jpg", createdAt: 1500000000, modifiedAt: 0, mediaType: "photo" }]);
      return true;
    });
    (resolveAsset as jest.Mock).mockImplementationOnce(async (a: object) => ({ asset: { ...a, uri: "file://old", size: 10 } }));
    const out = await runBackup("w1", undefined, { auto: true });
    expect(enqueued()).toEqual(["old.jpg"]);
    expect(resolveAsset).toHaveBeenCalledTimes(1);
    expect(out.planned).toBe(1);
    expect(out.stagingMs).toBeGreaterThanOrEqual(0);
  });

  it("applies the current selection, and leaves a manual run to its full scan", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, mediaTypes: ["photo"] } } });
    (listOwed as jest.Mock).mockResolvedValueOnce([owedRow("clip", "clip.mp4")]);
    await runBackup("w1", undefined, { auto: true });
    expect(resolveAsset).not.toHaveBeenCalled();

    (listOwed as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    await runBackup("w1");
    expect(listOwed).not.toHaveBeenCalled();
  });

  it("on Android charges a row whose file is gone, so it stops being read on every wake", async () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    try {
      (listOwed as jest.Mock).mockResolvedValueOnce([owedRow("gone", "gone.jpg")]);
      (resolveAsset as jest.Mock).mockResolvedValueOnce({ asset: null, reason: "unreadable" });
      await runBackup("w1", undefined, { auto: true });
    } finally {
      Object.defineProperty(Platform, "OS", { value: os, configurable: true });
    }
    expect(bumpAttempts).toHaveBeenCalledWith("w1", "gone", expect.any(String), "unreadable");
  });

  it("reaches a Live Photo's unfinished motion half through its still", async () => {
    rows.set("still", owedRow("still", "s.heic", { status: "uploaded", pair_checked: 1 }));
    rows.set("still#video", owedRow("still#video", "s.MOV"));
    (listOwed as jest.Mock).mockResolvedValueOnce([rows.get("still#video")]);
    (resolvePairedVideo as jest.Mock).mockResolvedValueOnce({ uri: "file://s.mov", name: "s.MOV", size: 5 });
    await runBackup("w1", undefined, { auto: true });
    expect(enqueued()).toEqual(["s.MOV"]);
  });
});

describe("dropUnstartedBackupItems", () => {
  it("takes nothing while no deadline has passed: the queue belongs to a run the user started", () => {
    mockItems = [{ id: "bk_a_1", status: "queued" }];
    mockPastDeadline.on = false;
    try { expect(dropUnstartedBackupItems()).toBe(0); } finally { mockPastDeadline.on = true; }
    expect(mockItems).toHaveLength(1);
  });

  it("removes queued backup items only, leaving uploads in flight and the user's own picks, and charges nothing", () => {
    (setStatus as jest.Mock).mockClear();
    (purgeBackupUploadRegistry as jest.Mock).mockClear();
    mockItems = [
      { id: "bk_a_1", status: "queued" },
      { id: "bk_b_2", status: "uploading" },
      { id: "bk_c_3", status: "done" },
      { id: "user_1", status: "queued" },
    ];

    expect(dropUnstartedBackupItems()).toBe(1);

    expect(mockItems.map((i) => (i as { id: string }).id)).toEqual(["bk_b_2", "bk_c_3", "user_1"]);
    expect(purgeBackupUploadRegistry).toHaveBeenCalledWith(["bk_a_1"]);
    // The row stays pending: the upload was never tried.
    expect(setStatus).not.toHaveBeenCalled();
  });

  it("is a no-op with nothing queued", () => {
    (purgeBackupUploadRegistry as jest.Mock).mockClear();
    mockItems = [{ id: "bk_b_2", status: "uploading" }];
    expect(dropUnstartedBackupItems()).toBe(0);
    expect(purgeBackupUploadRegistry).not.toHaveBeenCalled();
  });
});

describe("runBackup - bounded windows scan from the watermark", () => {
  it("skips the daily full reconcile when the caller has a deadline", async () => {
    // A stale last full scan would normally mean a full reconcile.
    (getWatermark as jest.Mock).mockResolvedValueOnce({ newestCreatedAt: 1710000000, lastFullScanAt: 0 });
    (scanAssets as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });

    await runBackup("w1", undefined, { auto: true, deadlineMs: Date.now() + 60_000 });

    // Incremental: from the watermark (minus the overlap), never the whole library.
    expect(scanAssets).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ createdAfter: 1710000000 - 3600 }));
  });

  it("still full-reconciles on an unbounded auto run with a stale watermark", async () => {
    (getWatermark as jest.Mock).mockResolvedValueOnce({ newestCreatedAt: 1710000000, lastFullScanAt: 0 });
    (scanAssets as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });

    await runBackup("w1", undefined, { auto: true });

    expect((scanAssets as jest.Mock).mock.calls[0][1]).not.toHaveProperty("createdAfter");
  });
});

describe("runBackup - heals platform-retired rows once per app version", () => {
  beforeEach(() => {
    __resetHealedVersion();
    (healPlatformErrors as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementation(async (onBatch: any) => { await onBatch([]); return true; });
  });
  afterAll(() => {
    (scanAssets as jest.Mock).mockImplementation(async (onBatch: any) => {
      await onBatch([
        { id: "small_new", filename: "a.jpg", uri: "file://a", size: 100, createdAt: 1710000000, mediaType: "photo" },
        { id: "dup", filename: "b.jpg", uri: "file://b", size: 200, createdAt: 1710000000, mediaType: "photo" },
        { id: "big", filename: "v.mp4", uri: "file://v", size: 60 * 1024 * 1024, createdAt: 1710000000, mediaType: "video" },
      ]);
      return true;
    });
  });

  it("runs the heal on the first unbounded run only, with the native, server and translated wordings", async () => {
    await runBackup("w1");
    await runBackup("w1");
    expect(healPlatformErrors).toHaveBeenCalledTimes(1);
    const patterns = (healPlatformErrors as jest.Mock).mock.calls[0][0] as string[];
    expect(patterns).toEqual(expect.arrayContaining([
      "task missing after relaunch", "http 403", "job missing after relaunch", "object never registered", "HTTP 403", "HTTP 0",
    ]));
  });

  it("does not spend a bounded window on it", async () => {
    await runBackup("w1", undefined, { auto: true, deadlineMs: Date.now() + 20_000 });
    expect(healPlatformErrors).not.toHaveBeenCalled();
  });
});

describe("runBackup - a 0-byte asset is recorded, not re-stat'd every run", () => {
  const rows = () => (jest.requireMock("./ledger") as any).__rows as Map<string, any>;
  const empty = { id: "zero", filename: "z.jpg", uri: "file://z", size: 0, createdAt: 1710000000, mediaType: "photo" };
  const scanOne = (a: Record<string, unknown>) => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([a]); return true; });
  };

  beforeEach(() => {
    rows().clear();
    (mockEnqueue as jest.Mock).mockClear();
    (setStatus as jest.Mock).mockClear();
    (mockUpsertAsset as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockResolvedValue({ asset: null, reason: "empty" });
  });
  afterEach(() => { (resolveAsset as jest.Mock).mockImplementation(async (a: any) => ({ asset: a })); });

  it("writes a ledger row with an attempt and an explanation instead of uploading nothing", async () => {
    scanOne(empty);
    const res = await runBackup("w1");
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(res.unreadable).toBe(1);
    expect(mockUpsertAsset).toHaveBeenCalledWith(expect.objectContaining({ local_id: "zero" }));
    const call = (setStatus as jest.Mock).mock.calls.find((c) => c[1] === "zero");
    expect(call?.[2]).toBe("error");
    expect(call?.[3]).toMatchObject({ incAttempts: true });
    expect(String(call?.[3].lastError)).toMatch(/empty/i);
  });

  it("stops touching it once it has used up its attempts - no more 1.5s re-stat per run", async () => {
    rows().set("zero", { workspace_id: "w1", local_id: "zero", status: "error", attempts: 5, pair_checked: 1 });
    scanOne(empty);
    const res = await runBackup("w1");
    expect(resolveAsset).not.toHaveBeenCalled();
    expect(res.unreadable).toBe(0);
  });

  it("leaves an unreadable (iCloud) asset alone - it may well download next run", async () => {
    (resolveAsset as jest.Mock).mockResolvedValue({ asset: null, reason: "unreadable" });
    scanOne({ ...empty, id: "icloudy" });
    const res = await runBackup("w1");
    expect(res.unreadable).toBe(1);
    expect((setStatus as jest.Mock).mock.calls.find((c) => c[1] === "icloudy")).toBeUndefined();
  });
});

describe("a large file and Stop", () => {
  const SIZE = 60 * 1024 * 1024;
  const video = (id: string) => ({ id, filename: `${id}.mp4`, uri: `file://${id}`, size: SIZE, createdAt: 1710000000, mediaType: "video" });
  const run = (...ids: string[]) => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch(ids.map(video)); return true; });
    return runBackup("w1");
  };
  const upload = uploadResumable as jest.Mock;
  beforeEach(() => { upload.mockClear(); (setStatus as jest.Mock).mockClear(); mockEnqueue.mockClear(); });

  it("ends the one on its way, which costs no attempt, and goes on from its parts next time", async () => {
    let atStop: boolean[] = [];
    let listening = 0;
    upload.mockImplementationOnce(async (_i, _w, _p, opts) => {
      listening = mockStoreListeners.size;
      await opts.onSession({ sessionId: "upl_stop", fileSize: SIZE });
      atStop = [opts.signal.aborted];
      stopBackup();
      atStop.push(opts.signal.aborted);
      throw new UploadCancelledError();
    });
    const res = await run("stop_1", "stop_2");

    expect(atStop).toEqual([false, true]);
    expect(res).toMatchObject({ largeUploaded: 0, largeFailed: 0 });
    expect(upload).toHaveBeenCalledTimes(1); // the second one is not started
    expect((setStatus as jest.Mock).mock.calls.filter((c) => c[2] === "error")).toEqual([]);
    expect(mockStoreListeners.size).toBe(listening - 1); // nobody watches for its row any more

    await run("stop_1");
    expect(upload.mock.calls[1][3].savedSession).toEqual({ sessionId: "upl_stop", fileSize: SIZE });
    expect((await getAsset("w1", "stop_1"))?.status).toBe("uploaded");
    expect(mockStoreListeners.size).toBe(listening - 1); // the same after one that went well
  });

  it("does not start one when Stop comes while its folder is looked up", async () => {
    (resolveBackupFolder as jest.Mock).mockImplementationOnce(async () => { stopBackup(); return "backup_folder_1"; });
    await run("stop_3");
    expect(upload).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("ends at the deadline without charging the file, and starts no other one", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch(["late_1", "late_2"].map(video)); return true; });
    const deadlineMs = Date.now() + 60_000;
    upload.mockImplementationOnce(async (_i, _w, _p, opts) => {
      expect(opts.deadlineAt()).toBe(deadlineMs);
      await opts.onSession({ sessionId: "upl_late", fileSize: SIZE });
      throw new UploadWindowClosedError();
    });
    const res = await runBackup("w1", undefined, { deadlineMs });

    expect(res).toMatchObject({ largeUploaded: 0, largeFailed: 0 });
    expect(upload).toHaveBeenCalledTimes(1);
    expect((setStatus as jest.Mock).mock.calls.filter((c) => c[2] === "error")).toEqual([]);
    expect((mockItems as { id: string }[]).some((i) => i.id.startsWith("bk_late_1"))).toBe(false);

    await run("late_1");
    expect(upload.mock.calls[1][3].savedSession).toEqual({ sessionId: "upl_late", fileSize: SIZE });
  });

  it("does not mix the parts of two versions of a video that was edited in between", async () => {
    upload.mockImplementationOnce(async (_i, _w, _p, opts) => {
      await opts.onSession({ sessionId: "upl_before", fileSize: SIZE - 1 });
      throw new Error("network dropped");
    });
    await run("edited");
    await run("edited");
    expect(upload.mock.calls[1][3].savedSession).toBeNull();
  });

  it("still goes on with a session from before the size was stored in it", async () => {
    upload.mockImplementationOnce(async (_i, _w, _p, opts) => {
      await opts.onSession({ sessionId: "upl_older" });
      throw new Error("network dropped");
    });
    await run("older");
    await run("older");
    expect(upload.mock.calls[1][3].savedSession).toEqual({ sessionId: "upl_older" });
  });
});

describe("stopBackup - the manual permission ends with the run", () => {
  /**
   * Stop deletes the queued/uploading items itself, so the completion
   * subscription never sees a last settle - the one path that hands the
   * "over mobile data this time" permission back. Without this the grant
   * outlived the run for the rest of the process (and, through the sign-out
   * purge, into the next account).
   */
  it("withdraws the one-off policy override", () => {
    mockResetManualRunOverride.mockClear();
    mockItems = [
      { id: "bk_a_1", name: "a.jpg", uri: "u", size: 1, mime: "image/jpeg", folderId: null, workspaceId: "w1", status: "uploading", progress: 0.3 },
      { id: "up_1_1", name: "b.pdf", uri: "u", size: 1, mime: "application/pdf", folderId: null, workspaceId: "w1", status: "queued", progress: 0 },
    ];
    stopBackup();
    expect(mockResetManualRunOverride).toHaveBeenCalledTimes(1);
    // Unchanged: the user's own upload is not a backup item and stays queued.
    expect((mockItems as { id: string }[]).map((i) => i.id)).toEqual(["up_1_1"]);
  });
});

const transport = jest.requireMock("./transport/backgroundTransport") as Record<string, jest.Mock>;
const native = (jest.requireMock("../../modules/dosya-background-upload") as { __native: Record<string, jest.Mock> }).__native;

describe("runBackup with the background transport", () => {
  const batch = (over: Partial<{ queued: number; deduped: number; unreadable: number; skippedLarge: number; large: unknown[]; planned: number; stagingMs: number; exhausted: boolean }> = {}) => ({
    queued: 0, deduped: 0, unreadable: 0, skippedLarge: 0, large: [], exhausted: true, ...over,
  });
  /** A `large` entry as the transport hands it back: over the single-shot cap,
   * staged, and typed by the native side. */
  const large = (localId: string, filename: string) => ({
    localId, path: `file:///staged/${filename}`, size: 60 * 1024 * 1024, filename, mime: "video/quicktime", createdAt: 1710000000,
  });

  beforeEach(() => {
    for (const fn of Object.values(transport)) fn.mockReset();
    transport.backgroundTransportAvailable.mockReturnValue(true);
    transport.queueNextBatch.mockResolvedValue(batch());
    transport.settleFinishedJobs.mockResolvedValue({ uploaded: 0, requeued: 0 });
    transport.cancelQueuedJobs.mockResolvedValue(undefined);
    transport.queuedJobCount.mockResolvedValue(0);
    native.removeStaged.mockClear();
    mockEnqueue.mockClear();
    mockPatch.mockClear();
    (recordFingerprint as jest.Mock).mockClear();
    (computeFingerprint as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockReset();
    (resolveAsset as jest.Mock).mockImplementation(async (a: unknown) => ({ asset: a }));
    (seedAssets as jest.Mock).mockClear();
    (uploadResumable as jest.Mock).mockReset();
    (uploadResumable as jest.Mock).mockResolvedValue("file_big");
    mockRunState.phase = "idle";
    mockRunState.workspaceId = null;
  });

  afterAll(() => {
    // Leave the transport inactive for anything that runs after this file's
    // last describe.
    transport.backgroundTransportAvailable.mockReturnValue(false);
  });

  it("seeds every scanned asset, then queues batches until the planner is exhausted, and never materialises in-process", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "a", filename: "a.jpg", createdAt: 1, modifiedAt: 1, mediaType: "photo" }]);
      return true;
    });
    transport.queueNextBatch
      .mockResolvedValueOnce(batch({ queued: 25, exhausted: false }))
      .mockResolvedValueOnce(batch({ queued: 0, exhausted: true }));

    const summary = await runBackup("w1", "Personal");

    expect(seedAssets).toHaveBeenCalledWith("w1", [{ local_id: "a", filename: "a.jpg", created_at: 1 }]);
    expect(resolveAsset).not.toHaveBeenCalled();
    expect(transport.queueNextBatch).toHaveBeenCalledTimes(2);
    expect(summary.scanned).toBe(1);
    expect(summary.enqueued).toBe(25);
    expect(useBackupRun.getState().phase).toBe("uploading");
    // Nothing went into the in-process upload store.
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("records how many jobs iOS holds BEFORE handing the run over, so the drain check cannot end it early", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => {
      await onBatch([{ id: "a", filename: "a.jpg", createdAt: 1, modifiedAt: 1, mediaType: "photo" }]);
      return true;
    });
    transport.queueNextBatch.mockResolvedValueOnce(batch({ queued: 25, exhausted: true }));
    transport.queuedJobCount.mockResolvedValue(25);
    mockSetBackgroundJobs.mockClear();
    mockStartUpload.mockClear();

    await runBackup("w1", "Personal");

    expect(mockSetBackgroundJobs).toHaveBeenCalledWith(25);
    // Order matters: startUpload is what arms settleRunIfDrained, and the
    // count has to be in place by then or the run goes idle on the spot.
    expect(mockSetBackgroundJobs.mock.invocationCallOrder[0]).toBeLessThan(mockStartUpload.mock.invocationCallOrder[0]);
  });

  it("stops topping up as soon as a batch queues nothing, even when the planner says it is not exhausted", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    // The shape the transport returns when photo access is denied or the
    // upload block is set: nothing queued, and not exhausted either.
    transport.queueNextBatch.mockResolvedValue(batch({ queued: 0, exhausted: false }));

    await runBackup("w1");

    expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
  });

  it("keeps checking past a window that was all already-uploaded files, until the planner is exhausted", async () => {
    // A re-login (empty ledger) with the whole library already on the server:
    // every 100-row window comes back deduped with nothing queued. Treating
    // that as "nothing to do" ended each run about a second in, one window
    // into the library (Firat, 1.2.1 build 71). Deduped rows are marked
    // uploaded, so each window moves on - the loop cannot spin.
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch
      .mockResolvedValueOnce(batch({ deduped: 100, exhausted: false }))
      .mockResolvedValueOnce(batch({ deduped: 100, exhausted: false }))
      .mockResolvedValueOnce(batch({ queued: 3, deduped: 40, exhausted: true }));

    const summary = await runBackup("w1");

    expect(transport.queueNextBatch).toHaveBeenCalledTimes(3);
    expect(summary.deduped).toBe(240);
    expect(summary.enqueued).toBe(3);
  });

  it("still stops on a window that only found unreadable files (no progress to make)", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValue(batch({ unreadable: 5, exhausted: false }));

    await runBackup("w1");

    expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
  });

  it("settles finished jobs before planning, so a relaunch's results are recorded first", async () => {
    const order: string[] = [];
    transport.settleFinishedJobs.mockImplementationOnce(async () => { order.push("settle"); return { uploaded: 0, requeued: 0 }; });
    transport.queueNextBatch.mockImplementationOnce(async () => { order.push("plan"); return batch(); });

    await runBackup("w1");

    expect(order).toEqual(["settle", "plan"]);
  });

  it("uploads a batch's large staged files in-process, fingerprints them, and removes each staged copy exactly once", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValueOnce(batch({ large: [large("bigmov", "bigmov.mov")] }));

    const summary = await runBackup("w1");

    expect(uploadResumable).toHaveBeenCalledWith(
      expect.objectContaining({ name: "bigmov.mov", uri: "file:///staged/bigmov.mov", mime: "video/quicktime" }),
      "w1",
      expect.any(Function),
      expect.anything(),
    );
    expect(summary.largeUploaded).toBe(1);
    // The transport hands large files back unhashed: this loop hashes the
    // staged copy so the file still gets a server-dedup entry.
    expect(computeFingerprint).toHaveBeenCalledWith("file:///staged/bigmov.mov", 60 * 1024 * 1024);
    expect(recordFingerprint).toHaveBeenCalledWith("w1", "fp:file:///staged/bigmov.mov", "file_big");
    expect(native.removeStaged.mock.calls.flatMap((c) => c[0])).toEqual(["file:///staged/bigmov.mov"]);
  });

  it("uploads a large staged file with the type the native side gave it, not one guessed from the extension", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValueOnce(batch({
      large: [{ ...large("odd", "IMG_0001.bin"), mime: "video/quicktime" }],
    }));

    await runBackup("w1");

    expect(uploadResumable).toHaveBeenCalledWith(
      expect.objectContaining({ name: "IMG_0001.bin", mime: "video/quicktime" }),
      "w1",
      expect.any(Function),
      expect.anything(),
    );
  });

  it("takes a large staged file once even when a later batch hands the same one back", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    // The row stays `pending` until this run uploads it, so the planner can
    // legitimately return it again while it is still topping up.
    const v = large("again", "again.mov");
    transport.queueNextBatch
      .mockResolvedValueOnce(batch({ queued: 30, exhausted: false, large: [v] }))
      .mockResolvedValueOnce(batch({ queued: 0, exhausted: true, large: [v] }));

    const summary = await runBackup("w1");

    expect(uploadResumable).toHaveBeenCalledTimes(1);
    expect(summary.largeUploaded).toBe(1);
    expect(summary.largeFailed).toBe(0);
    expect(native.removeStaged.mock.calls.flatMap((c) => c[0])).toEqual(["file:///staged/again.mov"]);
  });

  it("outside a window, a policy hold ends the run before planning - no iCloud exports over cellular", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    mockHold.reason = "waiting for Wi-Fi";
    try {
      await runBackup("w1");
    } finally {
      mockHold.reason = null;
    }

    expect(transport.queueNextBatch).not.toHaveBeenCalled();
  });

  it("inside a window, a Wi-Fi hold still plans, for later over Wi-Fi and without downloads", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValueOnce(batch({ queued: 3, exhausted: true }));
    mockHold.reason = "waiting for Wi-Fi";
    try {
      await runBackup("w1", undefined, { auto: true, window: "relaunch", deadlineMs: Date.now() + 10_000 });
    } finally {
      mockHold.reason = null;
    }

    expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
    const budget = transport.queueNextBatch.mock.calls[0][1] as { deadlineMs: number; allowNetwork: boolean; allowsCellular?: boolean; maxFiles?: number };
    expect(budget.allowsCellular).toBe(false);
    expect(budget.allowNetwork).toBe(false);
    expect(budget.maxFiles).toBeUndefined();
  });

  it("inside a window, a charger or heat hold plans one bounded batch of local files", async () => {
    for (const reason of ["waiting for charger", "keeping cool"]) {
      transport.queueNextBatch.mockClear();
      (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
      // Not exhausted: an ordinary window would top up again.
      transport.queueNextBatch.mockResolvedValue(batch({ queued: 5, exhausted: false }));
      mockHold.reason = reason;
      try {
        await runBackup("w1", undefined, { auto: true, window: "relaunch", deadlineMs: Date.now() + 10_000 });
      } finally {
        mockHold.reason = null;
      }
      expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
      const budget = transport.queueNextBatch.mock.calls[0][1] as { allowNetwork: boolean; maxFiles?: number };
      expect(budget.maxFiles).toBe(BATTERY_HOLD_LOCAL_FILES);
      expect(BATTERY_HOLD_LOCAL_FILES).toBe(5);
      expect(budget.allowNetwork).toBe(false);
    }
  });

  it("inside a window, the caller's own hold reading plans the same way", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValueOnce(batch({ queued: 2, exhausted: true }));
    await runBackup("w1", undefined, { auto: true, window: "relaunch", hold: "power", deadlineMs: Date.now() + 10_000 });
    const budget = transport.queueNextBatch.mock.calls[0][1] as { allowNetwork: boolean; maxFiles?: number };
    expect(budget.maxFiles).toBe(BATTERY_HOLD_LOCAL_FILES);
  });

  it("inside a window, offline plans nothing - planning needs the API", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    mockHold.reason = "offline";
    try {
      await runBackup("w1", undefined, { auto: true, window: "relaunch", deadlineMs: Date.now() + 10_000 });
    } finally {
      mockHold.reason = null;
    }
    expect(transport.queueNextBatch).not.toHaveBeenCalled();
  });

  it("the planner reads the deadline live, so a window that moves on is seen by the plan in flight", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    const deadline = { deadlineMs: Date.now() + 10_000 };
    transport.queueNextBatch.mockImplementationOnce(async (_ws: string, budget: { deadlineMs: number }) => {
      deadline.deadlineMs += 5_000;
      expect(budget.deadlineMs).toBe(deadline.deadlineMs);
      return batch({ queued: 1, exhausted: true });
    });
    await runBackup("w1", undefined, { auto: true, window: "relaunch", deadline });
    expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
  });

  it("still asks the planner past the staging deadline while the window is open, for copies already exported", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValueOnce(batch({ queued: 2, planned: 2, stagingMs: 0, exhausted: true }));
    const out = await runBackup("w1", undefined, { auto: true, window: "relaunch", deadline: { deadlineMs: Date.now() - 1, hardEndMs: Date.now() + 8_000 } });
    expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ enqueued: 2, planned: 2 });
  });

  it("a relaunch window stages only what is on the phone; other runs may download", async () => {
    (scanAssets as jest.Mock).mockImplementation(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValue(batch({ queued: 1, exhausted: true }));
    await runBackup("w1", undefined, { auto: true, window: "relaunch", deadlineMs: Date.now() + 10_000 });
    await runBackup("w1", undefined, { auto: true });
    const budgets = transport.queueNextBatch.mock.calls.map((c) => c[1] as { allowNetwork: boolean });
    expect(budgets.map((b) => b.allowNetwork)).toEqual([false, true]);
  });

  it("skips its own settle when the wake already settled this window", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    await runBackup("w1", undefined, { auto: true, settled: true });
    expect(transport.settleFinishedJobs).not.toHaveBeenCalled();
  });

  it("removes the staged copy of a large file whose upload failed, and of one the run never reached", async () => {
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch([]); return true; });
    transport.queueNextBatch.mockResolvedValueOnce(batch({
      large: [large("b1", "b1.mov"), large("b2", "b2.mov")],
    }));
    // A workspace-fatal error on the first file stops the loop before the second.
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new Error("Workspace storage limit reached"));

    const summary = await runBackup("w1");

    expect(summary.largeFailed).toBe(1);
    expect(summary.largeUploaded).toBe(0);
    expect(native.removeStaged.mock.calls.flatMap((c) => c[0]).sort()).toEqual(["file:///staged/b1.mov", "file:///staged/b2.mov"]);
    // The folder may be the reason; ./folders reads the text.
    expect(forgetFolderIfGone).toHaveBeenLastCalledWith("w1", expect.any(Number), "Workspace storage limit reached");
  });

  it("stopBackup cancels the workspace's queued jobs", () => {
    useBackupRun.setState({ workspaceId: "w1" });

    stopBackup();

    expect(transport.cancelQueuedJobs).toHaveBeenCalledWith("w1");
  });

  it("stopBackup after a relaunch falls back to the active workspace", () => {
    // The jobs outlived the process, so Stop is the first thing this process
    // does: no run has set useBackupRun.workspaceId, and without a fallback
    // the cancel would be skipped and iOS would keep uploading.
    useBackupRun.setState({ workspaceId: null });
    useWorkspaceStore.setState({ activeId: "w9" } as never);

    stopBackup();

    expect(transport.cancelQueuedJobs).toHaveBeenCalledWith("w9");
    useWorkspaceStore.setState({ activeId: null } as never);
  });

  it("stopBackup with no workspace at all cancels nothing", () => {
    useBackupRun.setState({ workspaceId: null });
    useWorkspaceStore.setState({ activeId: null } as never);

    stopBackup();

    expect(transport.cancelQueuedJobs).not.toHaveBeenCalled();
  });
});

describe("the automatic full reconcile resumes where it was cut off", () => {
  const progress = (jest.requireMock("./ledger") as { __progress: Map<string, { cursor: string | null; started_at: number }> }).__progress;
  const transport = jest.requireMock("./transport/backgroundTransport") as Record<string, jest.Mock>;
  const START = 1_700_000_000; // seconds
  let clock: jest.SpyInstance;
  let t = START * 1000;
  /** `n` photos, newest first, a second apart, the newest `newest`. */
  const library = (n: number, newest: number, prefix = "s") =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}${newest - i}`, filename: "a.jpg", createdAt: newest - i, modifiedAt: 0, mediaType: "photo" }));
  const pages = (assets: unknown[], stopAfter = Infinity) => (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: (a: unknown[]) => Promise<void>) => {
    for (let i = 0; i < assets.length; i += 100) {
      if (i / 100 === stopAfter) stopBackup();
      await onBatch(assets.slice(i, i + 100));
    }
    return true;
  });
  const seeded = () => (seedAssets as jest.Mock).mock.calls.flatMap((c) => (c[1] as { local_id: string }[]).map((a) => a.local_id));

  beforeEach(() => {
    t = START * 1000;
    clock = jest.spyOn(Date, "now").mockImplementation(() => t);
    progress.clear();
    transport.backgroundTransportAvailable.mockReturnValue(true);
    transport.queueNextBatch.mockResolvedValue({ queued: 0, deduped: 0, unreadable: 0, skippedLarge: 0, large: [], exhausted: true });
    transport.settleFinishedJobs.mockResolvedValue({ uploaded: 0, requeued: 0 });
    transport.queuedJobCount.mockResolvedValue(0);
    transport.cancelQueuedJobs.mockResolvedValue(undefined);
    (getWatermark as jest.Mock).mockResolvedValue({ newestCreatedAt: START - 50, lastFullScanAt: START - 90_000 });
    for (const f of [seedAssets, setScanProgress, clearScanProgress, advanceWatermark]) (f as jest.Mock).mockClear();
  });
  afterEach(() => {
    clock.mockRestore();
    transport.backgroundTransportAvailable.mockReturnValue(false);
    (getWatermark as jest.Mock).mockResolvedValue(null);
  });

  it("saves its place every 500 assets and forgets it at the end", async () => {
    pages(library(1_200, START - 10));
    await runBackup("w1", undefined, { auto: true });
    const places = (setScanProgress as jest.Mock).mock.calls.map((c) => (c[1] as { cursor: string | null }).cursor);
    expect(places).toEqual([null, JSON.stringify({ album: null, before: START - 509 }), JSON.stringify({ album: null, before: START - 1_009 })]);
    expect(progress.size).toBe(0);
    expect(advanceWatermark).toHaveBeenCalledWith("w1", START - 10, expect.objectContaining({ fullScan: true }));
  });

  it("goes on from the saved place, takes what was photographed since, and only then counts as done", async () => {
    pages(library(1_000, START - 10), 6);
    await runBackup("w1", undefined, { auto: true });
    expect(advanceWatermark).not.toHaveBeenCalled();
    expect(progress.get("w1")?.cursor).toBe(JSON.stringify({ album: null, before: START - 609 }));

    (seedAssets as jest.Mock).mockClear();
    t += 3_600_000;
    pages([...library(2, START + 100, "new"), ...library(1_000, START - 10)]);
    await runBackup("w1", undefined, { auto: true });
    const ids = seeded();
    expect(ids.slice(0, 2)).toEqual([`new${START + 100}`, `new${START + 99}`]);
    expect(ids).toHaveLength(2 + 401); // the boundary second is looked at again
    expect(ids).not.toContain(`s${START - 10}`);
    expect(progress.size).toBe(0);
    expect(advanceWatermark).toHaveBeenCalledWith("w1", START + 100, expect.objectContaining({ fullScan: true }));
  });

  it("walks albums one by one and resumes in the right one", async () => {
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, filters: { ...DEFAULT_BACKUP_FILTERS, albumMode: "include", albumIds: ["A", "B"] } } });
    pages(library(100, START - 10, "a"));
    pages(library(300, START - 5, "b"), 1);
    await runBackup("w1", undefined, { auto: true });
    expect((scanAssets as jest.Mock).mock.calls.slice(-2).map((c) => c[1].filters.albumIds)).toEqual([["A"], ["B"]]);
    expect(JSON.parse(progress.get("w1")!.cursor!)).toEqual({ album: "B", before: START - 104 });
    (seedAssets as jest.Mock).mockClear();
    pages(library(100, START - 10, "a"));
    pages(library(300, START - 5, "b"));
    await runBackup("w1", undefined, { auto: true });
    expect(seeded().every((id) => id.startsWith("b"))).toBe(true);
    expect(seeded()).toHaveLength(201);
  });

  it("starts over when the place is days old, and never runs in a bounded window", async () => {
    progress.set("w1", { cursor: JSON.stringify({ album: null, before: START - 500 }), started_at: (START - 4 * 86_400) * 1000 });
    pages(library(100, START - 10));
    await runBackup("w1", undefined, { auto: true });
    expect(seeded()).toHaveLength(100);
    (setScanProgress as jest.Mock).mockClear();
    pages(library(100, START - 10));
    await runBackup("w1", undefined, { auto: true, deadlineMs: t + 20_000, window: "relaunch" });
    expect(setScanProgress).not.toHaveBeenCalled();
  });
});

describe("originals are located before a window plans", () => {
  const transport = jest.requireMock("./transport/backgroundTransport") as Record<string, jest.Mock>;
  // Every window ends at a time of its own, as real ones do.
  let nth = 0;
  const window = (ms = 60_000) => { nth += 1; const now = Date.now() + nth * 20; return { auto: true, window: "charge" as const, deadline: { deadlineMs: now + ms, hardEndMs: now + ms + 8_000 } }; };
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`);
  beforeEach(() => {
    transport.backgroundTransportAvailable.mockReturnValue(true);
    transport.queueNextBatch.mockReset().mockResolvedValue({ queued: 0, deduped: 0, unreadable: 0, skippedLarge: 0, large: [], exhausted: true });
    transport.settleFinishedJobs.mockResolvedValue({ uploaded: 0, requeued: 0 });
    transport.queuedJobCount.mockResolvedValue(0);
    (listUnclassified as jest.Mock).mockReset().mockResolvedValue([]);
    (setClassified as jest.Mock).mockClear();
    (classifyAssetsSafe as jest.Mock).mockReset().mockImplementation(async (l: string[]) => l.map((localId, i) => ({ localId, local: i % 2 === 0 })));
  });
  afterAll(() => { transport.backgroundTransportAvailable.mockReturnValue(false); });

  it("asks about the rows nobody has located, in batches, and records the answers before the plan", async () => {
    (listUnclassified as jest.Mock).mockResolvedValueOnce(ids(70));
    await runBackup("w1", undefined, window());
    expect(listUnclassified).toHaveBeenCalledWith("w1", 200, 5);
    expect((classifyAssetsSafe as jest.Mock).mock.calls.map((c) => c[0].length)).toEqual([50, 20]);
    expect((setClassified as jest.Mock).mock.calls[0][1]).toEqual(expect.arrayContaining([{ localId: "i0", local: true }, { localId: "i1", local: false }]));
    expect((setClassified as jest.Mock).mock.invocationCallOrder[1]).toBeLessThan(transport.queueNextBatch.mock.invocationCallOrder[0]);
  });

  it("asks about 200 at most in one window, however many runs it has", async () => {
    const w = window();
    (listUnclassified as jest.Mock).mockImplementation(async (_ws: string, limit: number) => ids(Math.min(limit, 150)));
    await runBackup("w1", undefined, w);
    await runBackup("w1", undefined, w);
    await runBackup("w1", undefined, w);
    expect((classifyAssetsSafe as jest.Mock).mock.calls.reduce((n, c) => n + c[0].length, 0)).toBe(200);
  });

  it("plans on when the library does not answer in time, or cannot say", async () => {
    (listUnclassified as jest.Mock).mockResolvedValue(ids(50));
    (classifyAssetsSafe as jest.Mock).mockImplementationOnce(() => new Promise(() => {}));
    const at = Date.now();
    await runBackup("w1", undefined, window(500));
    expect(Date.now() - at).toBeLessThan(400);
    expect(transport.queueNextBatch).toHaveBeenCalledTimes(1);
    (classifyAssetsSafe as jest.Mock).mockResolvedValueOnce(null);
    await runBackup("w1", undefined, window());
    expect(setClassified).not.toHaveBeenCalled();
    expect(transport.queueNextBatch).toHaveBeenCalledTimes(2);
  });

  it("is not done outside a window or in one of seconds; a charge window plans with downloads allowed", async () => {
    await runBackup("w1", undefined, { auto: true });
    await runBackup("w1", undefined, { ...window(), window: "relaunch" });
    expect(listUnclassified).not.toHaveBeenCalled();
    const abort = new AbortController();
    const w = window();
    await runBackup("w1", undefined, { ...w, window: "charge", deadline: { ...w.deadline, signal: abort.signal } });
    const budget = transport.queueNextBatch.mock.calls.at(-1)![1];
    expect(budget.allowNetwork).toBe(true);
    expect(budget.signal).toBe(abort.signal);
  });

  it("the in-process engine is used when the caller asks for it, and leaves the system's own jobs alone", async () => {
    const rows = (jest.requireMock("./ledger") as { __rows: Map<string, unknown> }).__rows;
    rows.set("held", { local_id: "held", status: "queued" });
    (resolveAsset as jest.Mock).mockClear();
    (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: (a: unknown[]) => Promise<void>) => {
      await onBatch([{ id: "held", filename: "h.jpg", uri: "file://h", size: 1, createdAt: 5, mediaType: "photo" }, { id: "free", filename: "f.jpg", uri: "file://f", size: 1, createdAt: 4, mediaType: "photo" }]);
      return true;
    });
    const res = await runBackup("w1", undefined, { engine: "in-process" });
    expect(transport.queueNextBatch).not.toHaveBeenCalled();
    expect((resolveAsset as jest.Mock).mock.calls.map((c) => c[0].id)).toEqual(["free"]);
    expect(res.enqueued).toBe(1);
  });
});

describe("runBackup - a ledger shared with the photo library's extension", () => {
  const ledger = jest.requireMock("./ledger") as { __rows: Map<string, any>; isLedgerShared: jest.Mock; releaseLeases: jest.Mock; leaseRows: jest.Mock };
  const photo = (id: string) => ({ id, filename: `${id}.jpg`, uri: `file://${id}`, size: 100, createdAt: 1710000000, mediaType: "photo" });
  const pending = (id: string, extra: object = {}) => ({ workspace_id: "w1", local_id: id, filename: `${id}.jpg`, size: 0, status: "pending", attempts: 0, fingerprint: null, mp_session: null, ...extra });
  const names = () => mockEnqueue.mock.calls.flatMap((c: any[]) => c[0]).map((i: any) => i.name);
  beforeEach(() => {
    ledger.__rows.clear();
    ledger.isLedgerShared.mockResolvedValue(true);
    mockEnqueue.mockClear();
    (uploadResumable as jest.Mock).mockClear();
    (resolveAsset as jest.Mock).mockClear();
  });
  afterEach(() => { ledger.isLedgerShared.mockResolvedValue(false); });
  const scan = (...assets: object[]) => (scanAssets as jest.Mock).mockImplementationOnce(async (onBatch: any) => { await onBatch(assets); return true; });

  it("leaves a row iOS has in hand unread, takes the others for itself, and takes over once that lease is out", async () => {
    ledger.__rows.set("theirs", pending("theirs", { lease_owner: "ext", lease_until: Date.now() + 60_000 }));
    ledger.__rows.set("expired", pending("expired", { lease_owner: "ext", lease_until: Date.now() - 1 }));
    ledger.__rows.set("done", pending("done", { status: "uploaded", ext_job_id: "J", pair_checked: 1 }));
    scan(photo("theirs"), photo("expired"), photo("done"), photo("fresh"));
    const res = await runBackup("w1", "Personal");
    expect(names().sort()).toEqual(["expired.jpg", "fresh.jpg"]);
    expect(res.enqueued).toBe(2);
    expect((resolveAsset as jest.Mock).mock.calls.map((c) => c[0].id)).toEqual(["expired", "fresh"]);
    expect(ledger.__rows.get("theirs")).toMatchObject({ status: "pending", lease_owner: "ext" });
    expect(ledger.__rows.get("done").status).toBe("uploaded");
    // In the pump: still held, for longer than a window.
    for (const id of ["expired", "fresh"]) expect(ledger.__rows.get(id)).toMatchObject({ lease_owner: "app" });
    expect(ledger.__rows.get("fresh").lease_until).toBeGreaterThan(Date.now() + 30 * 60_000);
  });

  it("drops an upload whose row the extension got to between the read and the queue", async () => {
    scan(photo("race"));
    (checkFingerprints as jest.Mock).mockImplementationOnce(async () => {
      Object.assign(ledger.__rows.get("race"), { lease_owner: "ext", lease_until: Date.now() + 60_000 });
      return {};
    });
    const res = await runBackup("w1", "Personal");
    expect(names()).toEqual([]);
    expect(res.enqueued).toBe(0);
    expect(purgeBackupUploadRegistry).toHaveBeenCalledWith([expect.stringContaining("bk_race_")]);
  });

  it("lets go of what it could not read and of a large file that has to wait", async () => {
    ledger.__rows.set("gone", pending("gone"));
    ledger.__rows.set("big", pending("big", { error_code: "too_large_for_host" }));
    (resolveAsset as jest.Mock).mockResolvedValueOnce({ asset: null, reason: "unreadable" });
    (uploadResumable as jest.Mock).mockRejectedValueOnce(new NoAnswerError("offline", false));
    scan(photo("gone"), { ...photo("big"), filename: "big.mp4", size: 200 * 1024 * 1024, mediaType: "video" });
    await runBackup("w1", "Personal");
    // Over the extension's limit: the app sends it, in parts.
    expect(uploadResumable).toHaveBeenCalledTimes(1);
    for (const id of ["gone", "big"]) expect(ledger.__rows.get(id)).toMatchObject({ status: "pending", lease_owner: null });
  });

  it("holds a row for ten minutes past the window it was taken in", async () => {
    ledger.__rows.set("w", pending("w"));
    ledger.leaseRows.mockClear();
    scan(photo("w"));
    const hardEndMs = Date.now() + 60_000;
    await runBackup("w1", "Personal", { deadline: { deadlineMs: hardEndMs - 8_000, hardEndMs } });
    expect(ledger.leaseRows).toHaveBeenCalledWith("w1", ["w"], "app", hardEndMs + 10 * 60_000);
  });
});
