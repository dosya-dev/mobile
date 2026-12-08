import { MAX_INLINE_TOKENS, MAX_MARKDOWN_BLOCKS, parseInline, parseMarkdown } from "./markdown";

describe("parseInline", () => {
  it("passes plain text through untouched", () => {
    expect(parseInline("just words")).toEqual([{ kind: "text", text: "just words" }]);
  });

  it("resolves bold, italic, code and links in one line", () => {
    expect(parseInline("a **b** *c* `d` [e](https://x.test)")).toEqual([
      { kind: "text", text: "a " },
      { kind: "bold", text: "b" },
      { kind: "text", text: " " },
      { kind: "italic", text: "c" },
      { kind: "text", text: " " },
      { kind: "code", text: "d" },
      { kind: "text", text: " " },
      { kind: "link", text: "e", url: "https://x.test" },
    ]);
  });

  it("bold wins over italic on the same asterisks", () => {
    expect(parseInline("**strong**")).toEqual([{ kind: "bold", text: "strong" }]);
  });

  it("keeps asterisks inside code spans literal", () => {
    expect(parseInline("`*ptr` rest")).toEqual([
      { kind: "code", text: "*ptr" },
      { kind: "text", text: " rest" },
    ]);
  });

  it("supports underscore emphasis", () => {
    expect(parseInline("__b__ _i_")).toEqual([
      { kind: "bold", text: "b" },
      { kind: "text", text: " " },
      { kind: "italic", text: "i" },
    ]);
  });

  it("leaves an unclosed marker as literal text", () => {
    expect(parseInline("2 * 3 = 6")).toEqual([{ kind: "text", text: "2 * 3 = 6" }]);
  });
});

describe("parseMarkdown", () => {
  it("splits headings, paragraphs and rules", () => {
    const blocks = parseMarkdown("# Title\n\nSome text\nsame paragraph\n\n---\n\nNext");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "hr", "paragraph"]);
    expect(blocks[1]).toMatchObject({ inline: [{ kind: "text", text: "Some text same paragraph" }] });
  });

  it("clamps deep headings to three visual levels", () => {
    expect(parseMarkdown("###### deep")[0]).toMatchObject({ kind: "heading", level: 3 });
  });

  it("keeps code fences verbatim - no emphasis inside", () => {
    const blocks = parseMarkdown("```ts\nconst a = b ** c;\n```");
    expect(blocks).toEqual([{ kind: "code", text: "const a = b ** c;", lang: "ts" }]);
  });

  it("survives an unclosed fence by swallowing to the end", () => {
    const blocks = parseMarkdown("```\nline1\nline2");
    expect(blocks).toEqual([{ kind: "code", text: "line1\nline2", lang: null }]);
  });

  it("collects list items, ordered and not", () => {
    const blocks = parseMarkdown("- one\n- two\n\n1. first\n2. second");
    expect(blocks[0]).toMatchObject({ kind: "list", ordered: false });
    expect((blocks[0] as { items: unknown[] }).items).toHaveLength(2);
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: true });
  });

  it("joins quote lines into one block", () => {
    const blocks = parseMarkdown("> a\n> b");
    expect(blocks).toEqual([{ kind: "quote", inline: [{ kind: "text", text: "a b" }] }]);
  });
});

// Strix F31 (CWE-1333): the inline parser rescanned the remainder per token,
// so 200 KiB of "[" took 39 s.
describe("parse cost", () => {
  // Fastest of three runs: a quadratic parse is slow every time, while a
  // loaded CI box only occasionally pauses one run.
  const time = (fn: () => unknown) => {
    let best = Infinity;
    for (let r = 0; r < 3; r++) { const t0 = Date.now(); fn(); best = Math.min(best, Date.now() - t0); }
    return best;
  };
  const KiB200 = 200 * 1024;

  it("parses the 200 KiB PoC document (one line of \"[\") in under 200 ms", () => {
    expect(time(() => parseMarkdown("[".repeat(KiB200)))).toBeLessThan(200);
  });

  // Was 39 s for "[" alone; linear stays far below a second even on a slow CI box.
  it.each(["*", "_", "`", "**", "[a](", "[a]", "*a", "_a", "[a](b"])("200 KiB of %j parses in linear time", (unit) => {
    const text = unit.repeat(Math.ceil(KiB200 / unit.length));
    expect(time(() => parseMarkdown(text))).toBeLessThan(1_000);
  });

  it("grows linearly, not quadratically", () => {
    // 4x the input: about 4x the time when linear, 16x when quadratic.
    const small = time(() => parseMarkdown("[".repeat(40_000)));
    const big = time(() => parseMarkdown("[".repeat(160_000)));
    expect(big).toBeLessThan(Math.max(small, 10) * 10);
  });

  it("caps tokens per block and keeps the rest as plain text", () => {
    const text = "[a](b) ".repeat(5_000);
    const tokens = parseInline(text);
    expect(tokens.length).toBeLessThanOrEqual(MAX_INLINE_TOKENS + 2);
    expect(tokens.at(-1)!.kind).toBe("text");
    expect(tokens.map((t) => (t.kind === "link" ? `[${t.text}](${t.url})` : t.text)).join("")).toBe(text);
  });

  it("caps blocks and shows the rest of the file as one paragraph", () => {
    const text = "- item\n".repeat(50_000);
    let blocks: ReturnType<typeof parseMarkdown> = [];
    expect(time(() => { blocks = parseMarkdown(text); })).toBeLessThan(500);
    const items = blocks.reduce((n, b) => n + (b.kind === "list" ? b.items.length : 0), 0);
    expect(items + blocks.length).toBeLessThanOrEqual(MAX_MARKDOWN_BLOCKS + 2);
    expect(blocks.at(-1)!.kind).toBe("paragraph");
  });

  it("matches the old grammar on ordinary edge cases", () => {
    expect(parseInline("**a*b**")).toEqual([{ kind: "text", text: "*" }, { kind: "italic", text: "a" }, { kind: "text", text: "b**" }]);
    expect(parseInline("[a](b c)")).toEqual([{ kind: "text", text: "[a](b c)" }]);
    expect(parseInline("[[x](y)")).toEqual([{ kind: "link", text: "[x", url: "y" }]);
    expect(parseInline("`a\nb` *c*")).toEqual([{ kind: "text", text: "`a\nb` " }, { kind: "italic", text: "c" }]);
    expect(parseInline("a_b_c")).toEqual([{ kind: "text", text: "a" }, { kind: "italic", text: "b" }, { kind: "text", text: "c" }]);
  });
});
