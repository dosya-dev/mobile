import { deriveEngineStatus, engineLabel } from "./engineStatus";

describe("deriveEngineStatus", () => {
  it("maps engine state to a status word", () => {
    expect(deriveEngineStatus({ phase: "scanning", hasActiveUploads: false, blocked: false, autoBackup: false })).toBe("scanning");
    expect(deriveEngineStatus({ phase: "uploading", hasActiveUploads: true, blocked: false, autoBackup: false })).toBe("backing-up");
    // scanning wins even if uploads are already in flight
    expect(deriveEngineStatus({ phase: "scanning", hasActiveUploads: true, blocked: false, autoBackup: false })).toBe("scanning");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: true, autoBackup: true })).toBe("paused");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: false, autoBackup: true })).toBe("protected");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: false, autoBackup: false })).toBe("ready");
  });

  it("reports a policy hold as a pause while a run is in progress, not when idle", () => {
    expect(deriveEngineStatus({ phase: "uploading", hasActiveUploads: true, blocked: false, autoBackup: true, holdReason: "waiting for Wi-Fi" })).toBe("holding");
    expect(deriveEngineStatus({ phase: "scanning", hasActiveUploads: false, blocked: false, autoBackup: true, holdReason: "waiting for charger" })).toBe("holding");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: false, autoBackup: true, holdReason: "waiting for Wi-Fi" })).toBe("protected");
  });

  it("lets a thermal pause win over everything else while work is pending, but not when idle", () => {
    expect(deriveEngineStatus({ phase: "uploading", hasActiveUploads: true, blocked: false, autoBackup: true, holdReason: "waiting for Wi-Fi", coolingDown: true })).toBe("cooling");
    expect(deriveEngineStatus({ phase: "scanning", hasActiveUploads: false, blocked: false, autoBackup: false, coolingDown: true })).toBe("cooling");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: false, autoBackup: true, coolingDown: true })).toBe("protected");
  });
});

describe("deriveEngineStatus - Protected must be earned", () => {
  // After a sign-out the ledger is empty and no run has happened, so an idle
  // engine with auto-backup on has checked nothing. "Protected" there was a
  // false claim (Firat, 1.2.1 build 69): it must read as ready to start.
  it("is ready, not protected, until a pass has run since sign-in", () => {
    const idle = { phase: "idle" as const, hasActiveUploads: false, blocked: false, autoBackup: true };
    expect(deriveEngineStatus({ ...idle, unverified: true })).toBe("ready");
    expect(deriveEngineStatus({ ...idle, unverified: false })).toBe("protected");
  });

  it("leaves running, paused and stopped states alone", () => {
    expect(deriveEngineStatus({ phase: "scanning", hasActiveUploads: false, blocked: false, autoBackup: true, unverified: true })).toBe("scanning");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: true, autoBackup: true, unverified: true })).toBe("paused");
    expect(deriveEngineStatus({ phase: "idle", hasActiveUploads: false, blocked: false, autoBackup: true, stoppedWithPending: true, unverified: true })).toBe("stopped");
  });
});

describe("engineLabel", () => {
  it.each([
    ["scanning", "Scanning…"],
    ["cooling", "Cooling down…"],
    ["backing-up", "Backing up"],
    ["paused", "Paused"],
    ["protected", "Protected"],
    ["ready", "Ready"],
  ] as const)("labels %s as %s", (status, label) => {
    expect(engineLabel(status)).toBe(label);
  });

  it("says what a held run is waiting for", () => {
    expect(engineLabel("holding", "waiting for Wi-Fi")).toBe("Paused - waiting for Wi-Fi");
    expect(engineLabel("holding", null)).toBe("Paused");
  });
});

// Seen on a phone 11-30: stopping a run midway jumped the ring to "Protected",
// tick and all, with six files still pending. It read as finished, or broken.
describe("a run the user stopped with files left", () => {
  const idle = { phase: "idle" as const, hasActiveUploads: false, blocked: false, autoBackup: true };
  it("is Stopped, not Protected", () => {
    expect(deriveEngineStatus({ ...idle, stoppedWithPending: true })).toBe("stopped");
    expect(engineLabel("stopped")).toBe("Stopped");
  });
  it("gives way to a real block, and to a run that has started again", () => {
    expect(deriveEngineStatus({ ...idle, blocked: true, stoppedWithPending: true })).toBe("paused");
    expect(deriveEngineStatus({ ...idle, phase: "scanning", stoppedWithPending: true })).toBe("scanning");
  });
  it("is Protected again once nothing is left", () => {
    expect(deriveEngineStatus({ ...idle, stoppedWithPending: false })).toBe("protected");
  });
});

// "Scanning" straight after "Stopped" read as starting over from nothing.
describe("continuing a run the user stopped", () => {
  const scan = { phase: "scanning" as const, hasActiveUploads: false, blocked: false, autoBackup: true };
  it("says Resuming while it checks what is left, then Backing up as usual", () => {
    expect(deriveEngineStatus({ ...scan, resuming: true })).toBe("resuming");
    expect(engineLabel("resuming")).toBe("Resuming…");
    expect(deriveEngineStatus({ ...scan, phase: "uploading", hasActiveUploads: true, resuming: true })).toBe("backing-up");
  });
  it("an ordinary run still says Scanning", () => {
    expect(deriveEngineStatus(scan)).toBe("scanning");
  });
});
