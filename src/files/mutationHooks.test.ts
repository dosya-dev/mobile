describe("removeWithTwin", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it("removeWithTwin trashes the still then its twin", async () => {
    const trashFile = jest.fn(async (_id: string) => {});
    jest.doMock("./mutations", () => ({ trashFile }));
    const { removeWithTwin } = require("./mutationHooks");
    const outcome = await removeWithTwin({ id: "s", live_video_id: "v" }, true);
    expect(trashFile.mock.calls.map((c) => c[0])).toEqual(["s", "v"]);
    expect(outcome).toEqual({ twinDeleted: true });
    const outcome2 = await removeWithTwin({ id: "s", live_video_id: "v" }, false);
    expect(trashFile).toHaveBeenLastCalledWith("s");
    expect(outcome2).toEqual({ twinDeleted: null });
  });

  it("withTwin false never touches the twin and reports twinDeleted: null", async () => {
    const trashFile = jest.fn(async (_id: string) => {});
    jest.doMock("./mutations", () => ({ trashFile }));
    const { removeWithTwin } = require("./mutationHooks");
    const outcome = await removeWithTwin({ id: "s", live_video_id: "v" }, false);
    expect(trashFile).toHaveBeenCalledTimes(1);
    expect(trashFile).toHaveBeenCalledWith("s");
    expect(outcome).toEqual({ twinDeleted: null });
  });

  it("a still delete that throws rejects and never reaches the twin", async () => {
    const trashFile = jest.fn(async (id: string) => {
      if (id === "s") throw new Error("still gone");
    });
    jest.doMock("./mutations", () => ({ trashFile }));
    const { removeWithTwin } = require("./mutationHooks");
    await expect(removeWithTwin({ id: "s", live_video_id: "v" }, true)).rejects.toThrow("still gone");
    expect(trashFile).toHaveBeenCalledTimes(1);
    expect(trashFile).toHaveBeenCalledWith("s");
  });

  it("a twin delete that throws still deletes the still and reports twinDeleted: false", async () => {
    const trashFile = jest.fn(async (id: string) => {
      if (id === "v") throw new Error("twin gone");
    });
    jest.doMock("./mutations", () => ({ trashFile }));
    const { removeWithTwin } = require("./mutationHooks");
    const outcome = await removeWithTwin({ id: "s", live_video_id: "v" }, true);
    expect(trashFile.mock.calls.map((c) => c[0])).toEqual(["s", "v"]);
    expect(outcome).toEqual({ twinDeleted: false });
  });
});
