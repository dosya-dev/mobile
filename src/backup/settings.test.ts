const mockMem = new Map<string, string>();
// Set to make every read throw, as the iOS keychain does before the first unlock.
const mockLocked = { value: false };
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => {
    if (mockLocked.value) throw new Error("User interaction is not allowed.");
    return mockMem.has(k) ? mockMem.get(k)! : null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockMem.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockMem.delete(k); }),
}));

jest.mock("./ledger", () => ({
  distinctWorkspaceIds: jest.fn(async () => ["wA", "wB"]),
  deletePending: jest.fn(async () => 0),
  clearScanProgress: jest.fn(async () => {}),
  setExtState: jest.fn(async () => {}),
  nativeWatermarkKey: (id: string) => `taken_${id}`, nativeAddedKey: (id: string) => `added_${id}`,
  WORKER_STATE_KEYS: { jsRequested: "requested" },
}));
const mockWorker = { own: false };
jest.mock("../../modules/dosya-backup-service", () => ({ isWorkerConfigSupported: () => mockWorker.own }));
jest.mock("./watermark", () => ({ clearWatermarks: jest.fn(async () => {}) }));

import {
  useBackupSettings, DEFAULT_BACKUP_SETTINGS, DEFAULT_REMINDER_HOUR, getLastRunAt, setLastRunAt, __resetBackupSettingsHydration,
  getHealedVersion, setHealedVersion, resetBackupSettings,
} from "./settings";
import { clearScanProgress, distinctWorkspaceIds, deletePending, setExtState } from "./ledger";
import { clearWatermarks } from "./watermark";
import { DEFAULT_BACKUP_FILTERS } from "./filters";

beforeEach(() => {
  jest.clearAllMocks();
  (distinctWorkspaceIds as jest.Mock).mockResolvedValue(["wA", "wB"]);
  mockMem.clear();
  mockLocked.value = false;
  useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
  // hydrate() only reads once per process; each spec is a new "process".
  __resetBackupSettingsHydration();
});

describe("backup settings store", () => {
  it("defaults to safe values (auto off, wifi-only on, delete off)", () => {
    expect(useBackupSettings.getState().settings).toEqual({
      autoBackup: false, wifiOnly: true, chargingOnly: false, deleteAfterBackup: false, minBatteryPercent: 20, destinationIds: [],
      // The everything shape: an upgrading install must behave exactly as it did
      // before filters existed, until the user changes something.
      filters: DEFAULT_BACKUP_FILTERS, filtersMigrated: false, albumDefaultsApplied: false,
      backgroundTransport: true,
      overnightBackup: false, reminderHour: null,
      androidWorkerConstraints: { requiresCharging: false, requiresUnmetered: true, requiresBatteryNotLow: true },
      hostUpload: { enabled: false, checkedAt: null },
    });
  });

  it("update() merges + persists a patch", async () => {
    await useBackupSettings.getState().update({ autoBackup: true, wifiOnly: false });
    expect(useBackupSettings.getState().settings.autoBackup).toBe(true);
    expect(useBackupSettings.getState().settings.wifiOnly).toBe(false);
    // Re-hydrate a fresh store from persisted storage.
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
    __resetBackupSettingsHydration();
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings.autoBackup).toBe(true);
    expect(useBackupSettings.getState().settings.wifiOnly).toBe(false);
  });

  it("hydrate() with nothing stored keeps defaults", async () => {
    await useBackupSettings.getState().hydrate();
    // Fresh install: defaults, except that it is marked migrated so it never
    // sees the one-time "choose what to back up" card meant for upgrades.
    expect(useBackupSettings.getState().settings).toEqual({ ...DEFAULT_BACKUP_SETTINGS, filtersMigrated: true });
  });

  it("hydrates an upgrading install to the everything shape", async () => {
    // A pre-filters install: settings exist, but no `filters` key.
    mockMem.set("dosya.backup.settings", JSON.stringify({ autoBackup: true, wifiOnly: false }));
    await useBackupSettings.getState().hydrate();
    const s = useBackupSettings.getState().settings;
    expect(s.autoBackup).toBe(true);
    expect(s.wifiOnly).toBe(false);
    expect(s.filters).toEqual(DEFAULT_BACKUP_FILTERS);
    // False, so the Backup tab shows the one-time card.
    expect(s.filtersMigrated).toBe(false);
  });

  it("merges a partial stored filters object instead of replacing it wholesale", async () => {
    // Written by an older build that only knew about mediaTypes.
    mockMem.set("dosya.backup.settings", JSON.stringify({ filters: { mediaTypes: ["photo"] } }));
    await useBackupSettings.getState().hydrate();
    const f = useBackupSettings.getState().settings.filters;
    expect(f.mediaTypes).toEqual(["photo"]);
    // Fields the old build never wrote must still be present, not undefined.
    expect(f.albumMode).toBe("all");
    expect(f.albumIds).toEqual([]);
    expect(f.maxBytes).toBeNull();
  });

  it("updateFilters patches one field without dropping the others", async () => {
    await useBackupSettings.getState().updateFilters({ mediaTypes: ["photo"] });
    const f = useBackupSettings.getState().settings.filters;
    expect(f.mediaTypes).toEqual(["photo"]);
    expect(f.albumMode).toBe("all");
    expect(f.maxBytes).toBeNull();
    // ...and it persists, so a relaunch keeps the choice.
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings.filters.mediaTypes).toEqual(["photo"]);
  });

  /**
   * A scan seeds a ledger row per admitted asset and the planner works from
   * those rows, not from the filters - so narrowing the filters changed
   * nothing about what was already queued up: deselect an album and the next
   * run went on uploading it, which is the opposite of what was just asked.
   */
  it("drops the rows the old filters seeded, everywhere, and clears the watermarks", async () => {
    await useBackupSettings.getState().updateFilters({ mediaTypes: ["photo"] });

    expect(distinctWorkspaceIds).toHaveBeenCalled();
    expect((deletePending as jest.Mock).mock.calls.map((c) => c[0])).toEqual(["wA", "wB"]);
    // Without this the next scan starts from where the last one finished and
    // never re-seeds the assets the NEW filters admit.
    expect(clearWatermarks).toHaveBeenCalled();
    // Nor may a half-finished full reconcile resume past what it skipped.
    expect(clearScanProgress).toHaveBeenCalledWith();
  });

  it("re-seeds nothing when the patch does not actually change the filters", async () => {
    await useBackupSettings.getState().updateFilters({ albumMode: "all" });
    expect(deletePending).not.toHaveBeenCalled();
    expect(clearWatermarks).not.toHaveBeenCalled();
    expect(clearScanProgress).not.toHaveBeenCalled();
  });

  it("has Android's worker look again as well, and JS go through the library for it", async () => {
    await useBackupSettings.getState().updateFilters({ albumMode: "include", albumIds: ["7"] });
    expect(setExtState).not.toHaveBeenCalled(); // no such worker here
    mockWorker.own = true;
    try {
      await useBackupSettings.getState().updateFilters({ albumMode: "include", albumIds: ["7", "8"] });
    } finally {
      mockWorker.own = false;
    }
    expect((setExtState as jest.Mock).mock.calls).toEqual([["taken_wA", null], ["added_wA", null], ["taken_wB", null], ["added_wB", null], ["requested", "1"]]);
  });

  it("still saves the filters when the ledger cannot be tidied", async () => {
    (distinctWorkspaceIds as jest.Mock).mockRejectedValueOnce(new Error("database is locked"));
    await expect(useBackupSettings.getState().updateFilters({ maxBytes: 100 })).resolves.toBeUndefined();
    expect(useBackupSettings.getState().settings.filters.maxBytes).toBe(100);
  });

  it("last-run timestamp round-trips", async () => {
    expect(await getLastRunAt()).toBeNull();
    await setLastRunAt(1710000000);
    expect(await getLastRunAt()).toBe(1710000000);
  });
});

describe("resetBackupSettings", () => {
  it("returns to defaults and forgets persisted settings + last-run (account purge)", async () => {
    await useBackupSettings.getState().update({ autoBackup: true });
    await setLastRunAt(1710000000);
    const { resetBackupSettings } = require("./settings");
    await resetBackupSettings();
    expect(useBackupSettings.getState().settings).toEqual(DEFAULT_BACKUP_SETTINGS);
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS, autoBackup: true } });
    await useBackupSettings.getState().hydrate(); // nothing persisted -> keeps current
    expect(await getLastRunAt()).toBeNull();
  });
});

describe("resolveBackupDestinations", () => {
  const { resolveBackupDestinations } = require("./settings");
  it("falls back to the active workspace when none are configured", () => {
    expect(resolveBackupDestinations("w1", { ...DEFAULT_BACKUP_SETTINGS })).toEqual(["w1"]);
    expect(resolveBackupDestinations(null, { ...DEFAULT_BACKUP_SETTINGS })).toEqual([]);
  });
  it("uses the configured set (deduped), ignoring the active workspace", () => {
    expect(
      resolveBackupDestinations("w1", { ...DEFAULT_BACKUP_SETTINGS, destinationIds: ["w2", "w3", "w2"] }),
    ).toEqual(["w2", "w3"]);
  });
});

describe("keychain unreadable (iOS refuses WHEN_UNLOCKED entries while the phone is locked)", () => {
  const SecureStore = jest.requireMock("expo-secure-store") as { getItemAsync: jest.Mock; setItemAsync: jest.Mock };
  const lockedOnce = (m: jest.Mock) => m.mockRejectedValueOnce(new Error("User interaction is not allowed."));

  it("getLastRunAt reads as no run rather than rejecting", async () => {
    lockedOnce(SecureStore.getItemAsync);
    await expect(getLastRunAt()).resolves.toBeNull();
  });

  it("setLastRunAt swallows a failed write: a finished run must not report 'Backup failed'", async () => {
    lockedOnce(SecureStore.setItemAsync);
    await expect(setLastRunAt(1710000000)).resolves.toBeUndefined();
  });

  it("hydrate() resolves on a failed read, stays unhydrated, and reads again next time", async () => {
    await useBackupSettings.getState().update({ autoBackup: true });
    __resetBackupSettingsHydration();
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS }, hydrated: false });

    lockedOnce(SecureStore.getItemAsync);
    // Resolves (never rejects), and says why nothing was read.
    await expect(useBackupSettings.getState().hydrate()).resolves.toBe("locked");
    expect(useBackupSettings.getState().hydrated).toBe(false);
    expect(useBackupSettings.getState().settings.autoBackup).toBe(false);

    // Unlocked now: the memoised attempt must not be the rejected one.
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().hydrated).toBe(true);
    expect(useBackupSettings.getState().settings.autoBackup).toBe(true);
  });
});

describe("hydrate() when the keychain cannot be read", () => {
  it("answers locked and stays unhydrated with the defaults, rather than reading as auto-backup off", async () => {
    mockMem.set("dosya.backup.settings", JSON.stringify({ ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }));
    mockLocked.value = true;
    await expect(useBackupSettings.getState().hydrate()).resolves.toBe("locked");
    expect(useBackupSettings.getState().hydrated).toBe(false);
    expect(useBackupSettings.getState().locked).toBe(true);
    // The in-memory default is not the user's choice; a caller must not act on it.
    expect(useBackupSettings.getState().settings.autoBackup).toBe(false);
  });

  it("the next hydrate after the phone unlocks reads the real settings", async () => {
    mockMem.set("dosya.backup.settings", JSON.stringify({ ...DEFAULT_BACKUP_SETTINGS, autoBackup: true }));
    mockLocked.value = true;
    await useBackupSettings.getState().hydrate();
    mockLocked.value = false;
    await expect(useBackupSettings.getState().hydrate()).resolves.toBe("ready");
    expect(useBackupSettings.getState().locked).toBe(false);
    expect(useBackupSettings.getState().hydrated).toBe(true);
    expect(useBackupSettings.getState().settings.autoBackup).toBe(true);
  });

  it("a readable store with nothing in it is ready, not locked", async () => {
    await expect(useBackupSettings.getState().hydrate()).resolves.toBe("ready");
    expect(useBackupSettings.getState().locked).toBe(false);
  });
});

describe("the healed-version marker", () => {
  it("is null until set, then reads back, and goes with the account purge", async () => {
    expect(await getHealedVersion()).toBeNull();
    await setHealedVersion("1.2.4 (90)");
    expect(await getHealedVersion()).toBe("1.2.4 (90)");
    await resetBackupSettings();
    expect(await getHealedVersion()).toBeNull();
  });

  it("reads as null while the keychain is locked, so the heal simply runs again later", async () => {
    await setHealedVersion("1.2.4 (90)");
    mockLocked.value = true;
    expect(await getHealedVersion()).toBeNull();
  });
});

describe("overnight, reminder and worker settings", () => {
  const persisted = () => JSON.parse(mockMem.get("dosya.backup.settings")!);

  it("an install from an older build gets them off, with the constraints following its own Wi-Fi and charger switches", async () => {
    mockMem.set("dosya.backup.settings", JSON.stringify({ autoBackup: true, wifiOnly: false, chargingOnly: true }));
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings).toMatchObject({
      overnightBackup: false, reminderHour: null,
      androidWorkerConstraints: { requiresCharging: true, requiresUnmetered: false, requiresBatteryNotLow: true },
    });
  });

  it("fills in constraint fields a stored value lacks", async () => {
    mockMem.set("dosya.backup.settings", JSON.stringify({ androidWorkerConstraints: { requiresCharging: true } }));
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings.androidWorkerConstraints).toEqual({ requiresCharging: false, requiresUnmetered: true, requiresBatteryNotLow: true });
  });

  it("the worker waits for a charger only while the user's switch says so", async () => {
    await useBackupSettings.getState().update({ chargingOnly: true });
    expect(persisted().androidWorkerConstraints.requiresCharging).toBe(true);
    await useBackupSettings.getState().update({ chargingOnly: false });
    expect(persisted().androidWorkerConstraints.requiresCharging).toBe(false);
  });

  it("the network constraint mirrors wifiOnly, in memory and on disk, whatever a patch says", async () => {
    await useBackupSettings.getState().update({ wifiOnly: false });
    expect(useBackupSettings.getState().settings.androidWorkerConstraints.requiresUnmetered).toBe(false);
    expect(persisted().androidWorkerConstraints.requiresUnmetered).toBe(false);
    await useBackupSettings.getState().update({ androidWorkerConstraints: { requiresCharging: false, requiresUnmetered: true, requiresBatteryNotLow: false } });
    expect(persisted().androidWorkerConstraints).toEqual({ requiresCharging: false, requiresUnmetered: false, requiresBatteryNotLow: false });
    expect(DEFAULT_BACKUP_SETTINGS.androidWorkerConstraints.requiresUnmetered).toBe(true);
  });

  it("keeps the reminder hour, and null once it is off", async () => {
    expect(DEFAULT_REMINDER_HOUR).toBe(21);
    await useBackupSettings.getState().update({ overnightBackup: true, reminderHour: DEFAULT_REMINDER_HOUR });
    expect(persisted()).toMatchObject({ overnightBackup: true, reminderHour: 21 });
    await useBackupSettings.getState().update({ reminderHour: null });
    expect(persisted().reminderHour).toBeNull();
  });
});

describe("what the server last said about uploads iOS makes on its own", () => {
  it("is off and never asked on a new install and on one from an older build", async () => {
    expect(DEFAULT_BACKUP_SETTINGS.hostUpload).toEqual({ enabled: false, checkedAt: null });
    mockMem.set("dosya.backup.settings", JSON.stringify({ autoBackup: true }));
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: false, checkedAt: null });
  });

  it("survives a restart, fills a partial value, and goes on sign-out", async () => {
    await useBackupSettings.getState().update({ hostUpload: { enabled: true, checkedAt: 1_900_000_000_000 } });
    useBackupSettings.setState({ settings: { ...DEFAULT_BACKUP_SETTINGS } });
    __resetBackupSettingsHydration();
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: true, checkedAt: 1_900_000_000_000 });

    mockMem.set("dosya.backup.settings", JSON.stringify({ hostUpload: { enabled: true } }));
    __resetBackupSettingsHydration();
    await useBackupSettings.getState().hydrate();
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: true, checkedAt: null });

    await resetBackupSettings();
    expect(useBackupSettings.getState().settings.hostUpload).toEqual({ enabled: false, checkedAt: null });
    expect(mockMem.has("dosya.backup.settings")).toBe(false);
  });
});
