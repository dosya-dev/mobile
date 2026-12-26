import { noteOpenedLink, startedByCode } from "./opened";

const CODE = "dosya://send-to-computer?v=2&r=K7MPX4QR2B&k=abc&n=Chrome%20on%20Mac";

describe("a start by the code on a computer", () => {
  it("is told once", () => {
    noteOpenedLink(CODE, true);
    expect(startedByCode()).toBe(true);
    expect(startedByCode()).toBe(false);
  });
  it("is neither a code opened later nor another link", () => {
    noteOpenedLink(CODE, false);
    noteOpenedLink("dosya://auth/callback?code=1", true);
    expect(startedByCode()).toBe(false);
  });
});
