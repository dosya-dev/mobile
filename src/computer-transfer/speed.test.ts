import { Speed } from "./speed";

describe("Speed", () => {
  it("says nothing in the first second", () => {
    const s = new Speed();
    expect(s.add(0, 0)).toBe(0);
    expect(s.add(0.5, 900)).toBe(0);
  });

  it("follows the last seconds, not the whole run", () => {
    const s = new Speed();
    for (let i = 0; i <= 20; i++) s.add(i, i * 10);
    let now = 0;
    for (let i = 21; i <= 30; i++) now = s.add(i, 200 + (i - 20) * 100);
    expect(now).toBe(100);
  });
});
