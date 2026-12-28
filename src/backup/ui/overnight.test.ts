import { clearManualStop, runBackup, stopBackup } from "@/backup/orchestrator";
import { startOvernightRun } from "./overnight";

jest.mock("@/backup/orchestrator", () => ({ runBackup: jest.fn(async () => ({})), stopBackup: jest.fn(), clearManualStop: jest.fn() }));
jest.mock("@/backup/settings", () => ({ setLastRunAt: jest.fn(async () => {}) }));
const mockEngine: { runOvernightSession?: jest.Mock } = {};
jest.mock("@/backup/background", () => mockEngine);

const two = [{ id: "a", name: "A" }, { id: "b" }];
beforeEach(() => {
  jest.clearAllMocks();
  delete mockEngine.runOvernightSession;
});

describe("startOvernightRun", () => {
  it("runs the engine's session and ends it through the signal when interrupted", async () => {
    let signal: AbortSignal | undefined;
    mockEngine.runOvernightSession = jest.fn(async (o: { signal: AbortSignal }) => { signal = o.signal; });
    const run = startOvernightRun(two);
    await run.done;
    expect(runBackup).not.toHaveBeenCalled();
    run.end("interrupted");
    expect(signal?.aborted).toBe(true);
    expect(stopBackup).not.toHaveBeenCalled();
  });

  it("Stop also stops the engine, once", async () => {
    mockEngine.runOvernightSession = jest.fn(async () => {});
    const run = startOvernightRun(two);
    run.end("user");
    run.end("user");
    expect(stopBackup).toHaveBeenCalledTimes(1);
    await run.done;
  });

  it("falls back to one ordinary pass over the destinations", async () => {
    await startOvernightRun(two).done;
    expect((runBackup as jest.Mock).mock.calls).toEqual([["a", "A"], ["b", undefined]]);
  });

  it("interrupting an ordinary pass stops it without latching automatic backup off", async () => {
    let release = () => {};
    (runBackup as jest.Mock).mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    const run = startOvernightRun(two);
    (clearManualStop as jest.Mock).mockClear();
    run.end("interrupted");
    release();
    await run.done;
    expect(stopBackup).toHaveBeenCalledTimes(1);
    expect(clearManualStop).toHaveBeenCalledTimes(1);
    expect(runBackup).toHaveBeenCalledTimes(1); // the second destination never starts
  });
});
