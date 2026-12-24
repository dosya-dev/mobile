import { parseComputerLink } from "./link";

const F = "A".repeat(43);
const T = "tok_en-tok_en-tok_en";
const link = (over: Record<string, string> = {}) =>
  "dosya://send-to-computer?" + Object.entries({ v: "1", h: "192.168.1.5,10.0.0.2", p: "50123", f: F, t: T, n: "Kaya%27s%20Mac", ...over }).map(([k, v]) => `${k}=${v}`).join("&");

describe("parseComputerLink", () => {
  it("reads a code of the desktop app", () => {
    expect(parseComputerLink(link())).toEqual({ hosts: ["192.168.1.5", "10.0.0.2"], port: 50123, fingerprint: F, token: T, name: "Kaya's Mac" });
  });

  it.each([
    ["another app's code", "https://example.com"],
    ["a version from the future", link({ v: "2" })],
    ["no address", link({ h: "evil.example.com" })],
    ["a port out of range", link({ p: "70000" })],
    ["a cut fingerprint", link({ f: "abc" })],
    ["a token that would break a header", link({ t: "aaaaaaaaaaaaaaaaaa%0d%0ax: y" })],
    ["broken escaping", link({ n: "%E0%A4%A" })],
  ])("refuses %s", (_what, text) => {
    expect(parseComputerLink(text)).toBeNull();
  });
});
