import { BrowseTimeoutError, withTimeout } from "./timeout";

describe("withTimeout", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("passes a result through and clears its timer", async () => {
    const out = withTimeout(Promise.resolve("ok"), 1000);
    await expect(out).resolves.toBe("ok");
    expect(jest.getTimerCount()).toBe(0);
  });

  it("passes a failure through unchanged", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 1000)).rejects.toThrow("boom");
    expect(jest.getTimerCount()).toBe(0);
  });

  it("rejects with BrowseTimeoutError once the budget is spent", async () => {
    const never = new Promise<string>(() => {});
    const out = withTimeout(never, 1000);
    const settled = out.catch((e) => e);
    await jest.advanceTimersByTimeAsync(999);
    await jest.advanceTimersByTimeAsync(1);
    const e = await settled;
    expect(e).toBeInstanceOf(BrowseTimeoutError);
    expect(e.message).toContain("1000");
  });
});
