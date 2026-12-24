import { signedInApps } from "./signedInApps";

const NOW = 1_800_000_000;
const DAY = 86_400;
const key = (lastUsed: number | null, expires: number | null = null) => ({ last_used_at: lastUsed, expires_at: expires });

describe("what else is signed in", () => {
  it("counts the keys that still work", () => {
    expect(signedInApps([key(NOW), key(NOW, NOW + 1), key(NOW, NOW), key(NOW, NOW - DAY)], 0, NOW)).toMatchObject({ apiKeys: 2, aiApps: 0 });
    expect(signedInApps([], 3, NOW)).toMatchObject({ apiKeys: 0, aiApps: 3 });
  });

  it.each([
    ["a key that was never used", [key(NOW), key(null)], 0, true],
    ["a key that was not used for more than thirty days", [key(NOW - 30 * DAY - 1)], 0, true],
    ["keys that are all in use", [key(NOW - 30 * DAY), key(NOW)], 0, false],
    ["a forgotten key that no longer works", [key(NOW), key(null, NOW - 1)], 0, false],
    ["keys in use, and an AI app", [key(NOW)], 1, false],
    ["AI apps alone", [], 1, true],
    ["AI apps and a key that ran out", [key(null, NOW - 1)], 1, true],
    ["nothing", [], 0, false],
  ])("starts the choice for %s", (_what, keys, aiApps, startsOn) => {
    expect(signedInApps(keys, aiApps, NOW).startsOn).toBe(startsOn);
  });
});
