import { deriveEngineStatus, engineLabel, waitingReasonLabel } from "./engineStatus";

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
    ["waiting", "Waiting"],
  ] as const)("labels %s as %s", (status, label) => {
    expect(engineLabel(status)).toBe(label);
  });

  it("says what a held run is waiting for", () => {
    expect(engineLabel("holding", "waiting for Wi-Fi")).toBe("Paused - waiting for Wi-Fi");
    expect(engineLabel("holding", null)).toBe("Paused");
  });

  it("names why idle rows are held, in the user's words, never as a raw code", () => {
    expect(engineLabel("waiting", null, "waiting for Wi-Fi")).toBe("Waiting for Wi-Fi");
    expect(engineLabel("waiting", null, "waiting for charger")).toBe("Waiting for the charger");
    expect(engineLabel("waiting", null, "expired_link")).toBe("Upload link expired, we will ask dosya's servers for a new one");
    expect(engineLabel("waiting", null, "busy")).toBe("Paused by dosya's servers for a moment, retrying");
    expect(engineLabel("waiting", null, "writes_paused")).toBe("Paused by dosya's servers for a moment, retrying");
    expect(engineLabel("waiting", null, "some_new_code")).toBe("Waiting");
    expect(engineLabel("waiting", null, null)).toBe("Waiting");
    expect(waitingReasonLabel("transport")).toBeNull();
  });
});

// "Protected" with a tick, over a library with files still to send, was the
// single most misleading word on the screen. It is earned by an empty
// count-down, not by auto-backup being switched on.
describe("deriveEngineStatus - Protected means nothing is left", () => {
  const idle = { phase: "idle" as const, hasActiveUploads: false, blocked: false, autoBackup: true, unverified: false };
  it("is Protected only when pending, queued and waiting are all zero", () => {
    expect(deriveEngineStatus({ ...idle, pending: 0, queued: 0, waiting: 0 })).toBe("protected");
    expect(deriveEngineStatus({ ...idle, pending: 1 })).toBe("ready");
    expect(deriveEngineStatus({ ...idle, queued: 1 })).toBe("ready");
    expect(deriveEngineStatus({ ...idle, pending: 2, waiting: 2 })).toBe("waiting");
  });
  it("keeps the old reading for callers that pass no counts", () => {
    expect(deriveEngineStatus(idle)).toBe("protected");
  });
  it("reads Waiting while idle rows are held, below a block or a stop", () => {
    expect(deriveEngineStatus({ ...idle, waiting: 3 })).toBe("waiting");
    expect(deriveEngineStatus({ ...idle, waiting: 3, blocked: true })).toBe("paused");
    expect(deriveEngineStatus({ ...idle, waiting: 3, stoppedWithPending: true })).toBe("stopped");
    expect(deriveEngineStatus({ ...idle, waiting: 3, autoBackup: false })).toBe("waiting");
  });
  it("lets a run in progress win over Waiting", () => {
    expect(deriveEngineStatus({ ...idle, phase: "uploading", hasActiveUploads: true, waiting: 3 })).toBe("backing-up");
    expect(deriveEngineStatus({ ...idle, phase: "scanning", waiting: 3 })).toBe("scanning");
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
