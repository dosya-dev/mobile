import { deriveAttention, attentionHeading, type AttentionInput } from "./attention";

const quiet: AttentionInput = {
  unfinishedSetup: null,
  photoAccess: true,
  limited: false,
  filtersMigrated: true,
  nothingSelected: false,
  excluded: null,
  blockReason: null,
  network: null,
  runActive: false,
};

const ids = (i: Partial<AttentionInput>) => deriveAttention({ ...quiet, ...i }).map((a) => a.id);

describe("deriveAttention", () => {
  it("is empty for a settled, healthy install", () => {
    expect(deriveAttention(quiet)).toEqual([]);
  });

  it("orders setup problems before policy holds, worst first", () => {
    expect(
      ids({
        unfinishedSetup: "other",
        photoAccess: false,
        limited: true,
        nothingSelected: true,
        filtersMigrated: false,
        excluded: { title: "Only 3 folders are backed up", detail: "8682 photos and videos in other folders on this phone are not backed up. Tap to choose folders." },
        blockReason: "Storage limit reached.",
        network: "offline",
      }),
    ).toEqual(["finish-setup", "photo-access", "limited-access", "nothing-selected", "choose-what", "excluded", "blocked", "offline"]);
  });

  it("carries the scope warning through as an actionable warn row", () => {
    const [item] = deriveAttention({
      ...quiet,
      excluded: { title: "Only photos and videos since 17 Sep 2025 are backed up", detail: "12000 older photos and videos on this phone are not backed up." },
    });
    expect(item.id).toBe("excluded");
    expect(item.tone).toBe("warn");
    expect(item.actionable).toBe(true);
    expect(item.title).toMatch(/since 17 Sep 2025/);
    expect(item.detail).toMatch(/12000 older/);
  });

  it("names why setup is unfinished", () => {
    const [denied] = deriveAttention({ ...quiet, unfinishedSetup: "denied" });
    expect(denied.title).toBe("Finish setting up backup");
    expect(denied.detail).toMatch(/Photo access is still off/);
    const [other] = deriveAttention({ ...quiet, unfinishedSetup: "other" });
    expect(other.detail).toMatch(/not chosen what to back up/);
  });

  it("does not raise the photo item until the permission read has resolved", () => {
    // `null` = still checking. Flashing "Allow photo access" at a user who
    // already granted it is the bug the old primer guarded against.
    expect(ids({ photoAccess: null })).toEqual([]);
    expect(ids({ photoAccess: false })).toEqual(["photo-access"]);
  });

  it("carries the block reason into the paused item", () => {
    const [blocked] = deriveAttention({ ...quiet, blockReason: "Storage limit reached." });
    expect(blocked.id).toBe("blocked");
    expect(blocked.detail).toBe("Storage limit reached. Tap to retry.");
    expect(blocked.actionable).toBe(true);
  });

  it("punctuates a raw block reason before appending the retry hint", () => {
    // Reasons are server error strings and do not reliably end in a full stop.
    const [blocked] = deriveAttention({ ...quiet, blockReason: "Storage quota exceeded" });
    expect(blocked.detail).toBe("Storage quota exceeded. Tap to retry.");
  });

  it("makes the blocked row inert while uploads are still draining", () => {
    // For the seconds between the block and the last in-flight upload settling
    // the engine press means STOP; a "tap to retry" row must not do that.
    const [blocked] = deriveAttention({ ...quiet, blockReason: "Storage limit reached.", runActive: true });
    expect(blocked.actionable).toBe(false);
  });

  it("warns about the one-time filter migration as information, not a fault", () => {
    const [item] = deriveAttention({ ...quiet, filtersMigrated: false });
    expect(item.id).toBe("choose-what");
    expect(item.tone).toBe("info");
    expect(item.detail).toMatch(/including media saved by other apps/);
  });

  describe("network", () => {
    it("explains an idle wait for Wi-Fi", () => {
      const [item] = deriveAttention({ ...quiet, network: "waiting-for-wifi" });
      expect(item.id).toBe("waiting-for-wifi");
      expect(item.detail).toMatch(/Automatic backup pauses on mobile data/);
    });

    it("leaves a mid-run Wi-Fi hold to the ring, which already says it", () => {
      expect(ids({ network: "waiting-for-wifi", runActive: true })).toEqual([]);
    });

    it("warns that a run now would use mobile data", () => {
      const [item] = deriveAttention({ ...quiet, network: "cellular-data" });
      expect(item.tone).toBe("warn");
      expect(item.actionable).toBe(false);
      expect(item.detail).toMatch(/mobile data/);
    });

    it("reports offline as a wait, not a fault", () => {
      const [item] = deriveAttention({ ...quiet, network: "offline" });
      expect(item.tone).toBe("info");
      expect(item.detail).toMatch(/resumes when a connection returns/i);
    });

    it("leaves a mid-run offline hold to the ring as well", () => {
      // backupHoldReason reports "offline" mid-run, so the core already says it.
      expect(ids({ network: "offline", runActive: true })).toEqual([]);
    });
  });
});

describe("deriveAttention - the phone's own settings", () => {
  const ios = { platform: "ios" } as const;
  const android = { platform: "android" } as const;

  it("raises nothing from a healthy phone, on either platform", () => {
    expect(ids({ ...ios, charging: true, pending: 0, lowPowerMode: false, blocks: [] })).toEqual([]);
    expect(ids({ ...android, charging: true, pending: 0, blocks: [], manufacturer: "Google" })).toEqual([]);
  });

  it("names Background App Refresh off only when the OS reports it, iOS only", () => {
    const [row] = deriveAttention({ ...quiet, ...ios, blocks: ["refreshOff"] });
    expect(row.id).toBe("background-refresh-off");
    expect(row.tone).toBe("warn");
    expect(row.actionable).toBe(true);
    expect(row.detail).toMatch(/only upload while the app is open/);
    expect(row.detail).toMatch(/Settings, General, Background App Refresh/);
    expect(ids({ ...ios, blocks: [] })).toEqual([]);
    expect(ids({ ...android, blocks: ["refreshOff"] })).toEqual([]);
  });

  it("offers the battery settings on Android when battery optimisation is on", () => {
    const [row] = deriveAttention({ ...quiet, ...android, blocks: ["batteryOptimized"] });
    expect(row.id).toBe("battery-optimised");
    expect(row.actionable).toBe(true);
    expect(row.actionLabel).toBe("Open battery settings");
    expect(row.detail).toMatch(/Allow background activity for dosya/);
    expect(ids({ ...ios, blocks: ["batteryOptimized"] })).toEqual([]);
  });

  it("adds the sleeping-apps guidance on Samsung phones only", () => {
    const [row] = deriveAttention({ ...quiet, ...android, manufacturer: "samsung" });
    expect(row.id).toBe("samsung-sleep");
    expect(row.tone).toBe("info");
    expect(row.detail).toMatch(/Never sleeping apps/);
    expect(ids({ ...android, manufacturer: "Google" })).toEqual([]);
    expect(ids({ ...android, manufacturer: null })).toEqual([]);
    expect(ids({ ...ios, manufacturer: "samsung" })).toEqual([]);
  });

  it("explains Low Power Mode without pretending a tap could switch it off", () => {
    const [row] = deriveAttention({ ...quiet, ...ios, lowPowerMode: true });
    expect(row.id).toBe("low-power-mode");
    expect(row.actionable).toBe(false);
    expect(row.detail).toMatch(/We continue when it is off or the iPhone is charging/);
    expect(ids({ ...android, lowPowerMode: true })).toEqual([]);
  });

  it("counts the photos still in iCloud", () => {
    const [row] = deriveAttention({ ...quiet, ...ios, icloudWaiting: 1900 });
    expect(row.id).toBe("icloud-waiting");
    expect(row.detail).toMatch(/1900 photos are stored in iCloud/);
    expect(ids({ ...ios, icloudWaiting: 0 })).toEqual([]);
  });

  describe("plug in tonight", () => {
    it("is raised with files left and no charger, with the honest count", () => {
      const [row] = deriveAttention({ ...quiet, ...ios, pending: 1100, uploaded: 2900, total: 4000, charging: false });
      expect(row.id).toBe("plug-in-tonight");
      expect(row.tone).toBe("info");
      expect(row.actionable).toBe(false);
      expect(row.detail).toBe("2900 of 4000 uploaded. Plug in tonight on Wi-Fi and we carry on while you sleep.");
    });
    it("drops the count when the library could not be counted", () => {
      const [row] = deriveAttention({ ...quiet, pending: 7, uploaded: 3, total: null, charging: false });
      expect(row.detail).toBe("Plug in tonight on Wi-Fi and we carry on while you sleep.");
    });
    it("stays off while charging, with nothing left, or before the first reading", () => {
      expect(ids({ pending: 5, charging: true })).toEqual([]);
      expect(ids({ pending: 0, charging: false })).toEqual([]);
      expect(ids({ pending: 5, charging: null })).toEqual([]);
    });
    it("comes last, after the faults", () => {
      expect(ids({ ...ios, blocks: ["refreshOff"], network: "offline", pending: 5, charging: false })).toEqual([
        "background-refresh-off",
        "offline",
        "plug-in-tonight",
      ]);
    });
  });
});

describe("deriveAttention - what the phone has scheduled", () => {
  it("says the charge window is set only when iOS took the request and files are left", () => {
    const scheduled = { platform: "ios", pending: 5, charging: true, chargeWindowScheduled: true };
    const [row] = deriveAttention({ ...quiet, ...scheduled });
    expect(row).toMatchObject({ id: "charge-window", tone: "info", actionable: false, title: "Set to continue while charging" });
    expect(row.detail).toMatch(/iOS decides when/);
    expect(deriveAttention({ ...quiet, ...scheduled, chargeWindowScheduled: false })).toEqual([]);
    expect(deriveAttention({ ...quiet, ...scheduled, pending: 0 })).toEqual([]);
    expect(deriveAttention({ ...quiet, ...scheduled, platform: "android" })).toEqual([]);
  });

  it.each([
    [true, true, "Runs while charging on Wi-Fi. Android decides when."],
    [true, false, "Runs while charging. Android decides when."],
    [false, true, "Runs on Wi-Fi. Android decides when."],
    [false, false, "Runs on any connection. Android decides when."],
  ])("names what the Android worker waits for (charging %s, Wi-Fi %s)", (charging, wifi, detail) => {
    const rows = deriveAttention({ ...quiet, platform: "android", pending: 5, charging: true, worker: { charging, wifi } });
    expect(rows.map((r) => [r.id, r.detail])).toEqual([["worker-schedule", detail]]);
  });
});

describe("attentionHeading", () => {
  it("is silent for a single item - the row speaks for itself", () => {
    expect(attentionHeading(0, true)).toBeNull();
    expect(attentionHeading(1, true)).toBeNull();
  });
  it("counts the items, worded for the first run or for a settled install", () => {
    expect(attentionHeading(2, true)).toBe("2 things before the first backup");
    expect(attentionHeading(3, false)).toBe("3 things need attention");
  });
});

it("gives the background-upload reason for full access, in the same row", () => {
  const [item, ...rest] = deriveAttention({ ...quiet, limited: true, systemUploadsNeedFullAccess: true });
  expect(rest).toEqual([]);
  expect(item).toMatchObject({ id: "limited-access", actionable: true, actionLabel: "Open Settings" });
  expect(item.detail).toBe("Background uploads need access to your whole library. Right now we only see the photos you selected.");
  const [plain] = deriveAttention({ ...quiet, limited: true });
  expect(plain.detail).toMatch(/^Only selected photos back up/);
  expect(ids({ limited: false, systemUploadsNeedFullAccess: true })).toEqual([]);
});
