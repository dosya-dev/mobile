import { inChunks } from "./chunk";

describe("inChunks", () => {
  it("sends 501 ids as two sequential requests and sums the results", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `f${i}`);
    const call = jest.fn(async (c: string[]) => c.length);
    expect(await inChunks(ids, call)).toBe(501);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[0][0]).toHaveLength(500);
    expect(call.mock.calls[1][0]).toEqual(["f500"]);
  });

  it("stops at the first failure", async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `f${i}`);
    const call = jest.fn().mockResolvedValueOnce(500).mockRejectedValueOnce(new Error("x"));
    await expect(inChunks(ids, call)).rejects.toThrow("x");
    expect(call).toHaveBeenCalledTimes(2);
  });
});
