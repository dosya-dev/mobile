import { renderHook } from "@testing-library/react-native";
import { useAlbumPeopleStep } from "./useAlbumPeopleStep";

let mockEngineState: { engine: unknown; status: unknown; error: unknown };
jest.mock("@/personas/device/engine-host", () => ({ usePersonasEngine: () => mockEngineState }));

const engine = (n: number) => ({ listPersonas: () => Array.from({ length: n }, (_, i) => ({ id: `p${i}` })) });
const READY = { state: "ready", read: 0, total: 0, reading: false, paused: false };
const run = () => renderHook(() => useAlbumPeopleStep("w1")).result.current;

describe("useAlbumPeopleStep", () => {
  it("is null while the engine is starting", () => {
    mockEngineState = { engine: engine(0), status: null, error: null };
    expect(run()).toBeNull();
  });

  it("is none with no Personas user here or an engine error", () => {
    mockEngineState = { engine: null, status: null, error: null };
    expect(run()).toEqual({ mode: "none" });
    mockEngineState = { engine: engine(2), status: READY, error: new Error("x") };
    expect(run()).toEqual({ mode: "none" });
  });

  it.each(["off", "needs_identity"])("is setup when Personas is %s (no Vault passphrase yet)", (state) => {
    mockEngineState = { engine: engine(0), status: { state }, error: null };
    expect(run()).toEqual({ mode: "setup", locked: false });
  });

  it("is setup, locked, when the Vault needs unlocking", () => {
    mockEngineState = { engine: engine(0), status: { state: "needs_unlock" }, error: null };
    expect(run()).toEqual({ mode: "setup", locked: true });
  });

  it("is faces with the count when ready with people, none when ready with nobody", () => {
    mockEngineState = { engine: engine(3), status: READY, error: null };
    expect(run()).toEqual({ mode: "faces", count: 3 });
    mockEngineState = { engine: engine(0), status: READY, error: null };
    expect(run()).toEqual({ mode: "none" });
  });
});
