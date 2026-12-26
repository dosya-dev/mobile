import { parseComputerLink } from "./link";

const F = "A".repeat(43);
const T = "tok_en-tok_en-tok_en";
const link = (over: Record<string, string> = {}) =>
  "dosya://send-to-computer?" + Object.entries({ v: "1", h: "192.168.1.5,10.0.0.2", p: "50123", f: F, t: T, n: "Kaya%27s%20Mac", ...over }).map(([k, v]) => `${k}=${v}`).join("&");

describe("parseComputerLink", () => {
  it("reads a code of the desktop app", () => {
    expect(parseComputerLink(link())).toEqual({ hosts: ["192.168.1.5", "10.0.0.2"], port: 50123, fingerprint: F, token: T, name: "Kaya's Mac" });
  });

  it("keeps the addresses of the network and drops the rest", () => {
    expect(parseComputerLink(link({ h: "8.8.8.8,172.20.10.2,169.254.3.4" }))?.hosts).toEqual(["172.20.10.2", "169.254.3.4"]);
  });

  it.each([
    ["another app's code", "https://example.com"],
    ["a version from the future", link({ v: "2" })],
    ["no address", link({ h: "evil.example.com" })],
    ["an address on the internet", link({ h: "203.0.113.7,172.32.0.1,127.0.0.1" })],
    ["an address that is none", link({ h: "192.168.1.999,10.0.0.01" })],
    ["a port out of range", link({ p: "70000" })],
    ["a cut fingerprint", link({ f: "abc" })],
    ["a token that would break a header", link({ t: "aaaaaaaaaaaaaaaaaa%0d%0ax: y" })],
    ["broken escaping", link({ n: "%E0%A4%A" })],
  ])("refuses %s", (_what, text) => {
    expect(parseComputerLink(text)).toBeNull();
  });
});
