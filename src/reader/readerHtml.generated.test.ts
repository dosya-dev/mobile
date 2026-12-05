import { createHash } from "crypto";
import { READER_HTML } from "./readerHtml.generated";

/**
 * readerHtml.generated.ts is an esbuild-minified bundle of reader-page/main.js
 * checked into the tree, and it is what actually ships - the WebView never
 * loads main.js. Asserting on main.js would therefore pass even if someone
 * edited the source and forgot `npm run build:reader`, leaving the shipped
 * bundle stale. These assertions run against the generated artifact.
 */
describe("READER_HTML", () => {
  it("contains a real bundle, not a stub", () => {
    expect(READER_HTML).toContain("<!doctype html>");
    expect(READER_HTML).not.toContain("<!--INJECT:BUNDLE-->");
    expect(READER_HTML.length).toBeGreaterThan(50_000);
  });

  it("enables the paginator's animated page turns", () => {
    // The attribute is the sole switch for foliate's eased page-turn
    // animation: paginator.js's #scrollTo assigns the offset instantly unless
    // hasAttribute('animated'). Minification rewrites identifiers but not
    // string literals, so both the setter and the paginator's own checks
    // survive verbatim.
    expect(READER_HTML).toContain('setAttribute?.("animated","")');
    expect(READER_HTML).toContain('hasAttribute("animated")');
  });

  it("classifies taps from touch events and exposes the host-driven page turn", () => {
    // The tap model lives on the host (bridge.ts's decideTap): the page
    // reports taps with a position and swipes, and turns pages only when
    // told to via __dosyaTurn. A stale bundle would still carry the old
    // click-based in-page zones and never post a swipe.
    expect(READER_HTML).toContain("__dosyaTurn");
    expect(READER_HTML).toContain('"touchend"');
    expect(READER_HTML).toContain('"swipe"');
  });

  it("still sets paginated flow alongside it", () => {
    // Animation only applies to paginated flow - a scrolled renderer has no
    // page turns to animate. If flow ever stops being set, the animation
    // assertion above would pass while doing nothing on device.
    expect(READER_HTML).toContain('setAttribute?.("flow","paginated")');
  });

  it("lets only its own bundle run: a script inside a book is blocked", () => {
    // Chapters render in blob: iframes that inherit this policy, and their
    // sandbox keeps allow-scripts (a WebKit event bug), so the CSP is what
    // stops a <script> or onload= in an EPUB/MOBI chapter from running and
    // posting to the native bridge (bounty 2026-12-04). 'unsafe-inline'
    // allowed any inline script; the hash allows exactly this bundle.
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(READER_HTML)?.[1] ?? "";
    const scriptSrc = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
    expect(scriptSrc).not.toContain("unsafe-inline");
    const scripts = [...READER_HTML.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map((m) => m[1]);
    expect(scripts).toHaveLength(1);
    const hash = createHash("sha256").update(scripts[0], "utf8").digest("base64");
    expect(scriptSrc).toBe(`script-src 'sha256-${hash}'`);
  });
});
