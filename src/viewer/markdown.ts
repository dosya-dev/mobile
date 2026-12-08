/**
 * Markdown parsed into renderable blocks.
 *
 * Hand-rolled for the same reason as csvTable.ts: the README/notes subset
 * that actually gets uploaded - headings, emphasis, code, lists, quotes,
 * links - is small, the body is capped at 200KB, and every maintained RN
 * markdown dependency drags in a full CommonMark AST for output we would
 * then have to restyle anyway. What this does not do (tables, images,
 * nesting) degrades to plain paragraph text, never to broken layout.
 */

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; url: string };

export type MdBlock =
  | { kind: "heading"; level: 1 | 2 | 3; inline: InlineToken[] }
  | { kind: "paragraph"; inline: InlineToken[] }
  | { kind: "code"; text: string; lang: string | null }
  | { kind: "quote"; inline: InlineToken[] }
  | { kind: "list"; ordered: boolean; items: InlineToken[][] }
  | { kind: "hr" };

/**
 * Inline emphasis, resolved earliest-match-first so `**a** and *b*` cannot
 * mis-nest. At one position the order is code, bold, italic, link. Code
 * spans are matched before emphasis on purpose: `*ptr` inside backticks must
 * stay literal.
 *
 * The grammar (each body runs to the first closing marker or newline):
 *   code   `x`         bold   **x** or __x__
 *   italic *x* or _x_  link   [text](url), url without ) or whitespace
 *
 * One left-to-right pass. The old version re-ran four regexes over the whole
 * remainder for every token, and each unanchored regex itself retried from
 * every position, so a body of 200 KiB of "[" took 39 s (Strix F31). Here
 * each "where is the next X" question is answered by a cursor that only ever
 * moves forward, so the whole scan is linear in the text.
 */

/** Tokens per block; anything past this stays as one plain run. */
export const MAX_INLINE_TOKENS = 1_000;

/**
 * Index of the first char at or after `from` that `hit` accepts (text.length
 * if none). `char`, when given, is the single char `hit` accepts, so the
 * forward search can use the native indexOf.
 */
function finder(text: string, hit: (c: string) => boolean, char?: string): (from: number) => number {
  // Invariant once set: no hit in [lo, at), and at is a hit or text.length.
  let lo = 0;
  let at = -1;
  return (from) => {
    if (from >= lo && from <= at) return at;
    if (from < lo && at >= lo) {
      for (let p = from; p < lo; p++) if (hit(text[p])) return p;
      return at;
    }
    let p: number;
    if (char !== undefined) {
      p = text.indexOf(char, from);
      if (p < 0) p = text.length;
    } else {
      p = from;
      while (p < text.length && !hit(text[p])) p++;
    }
    lo = from;
    at = p;
    return p;
  };
}

const isSpace = (c: string) => /\s/.test(c);

export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const one = (char: string) => finder(text, (c) => c === char, char);
  const nl = one("\n");
  const next = { "`": one("`"), "*": one("*"), _: one("_"), "]": one("]") };
  const urlEnd = finder(text, (c) => c === ")" || isSpace(c));
  /** First `c` or newline at or after `from`. */
  const upTo = (c: keyof typeof next, from: number) => {
    // A ternary, not Math.min: this runs once or twice per character.
    const a = next[c](from), b = nl(from);
    return a < b ? a : b;
  };

  // Reading past the end of a string is a slow path in JS engines (a
  // property lookup, not an index), and the scanner probes one past a
  // failed search on every character, so out-of-range reads return "".
  const ch = (k: number) => (k < text.length ? text[k] : "");

  const matchAt = (i: number): { token: InlineToken; end: number } | null => {
    const c = text[i];
    if (c === "`") {
      const j = upTo("`", i + 1);
      if (j > i + 1 && ch(j) === "`") return { token: { kind: "code", text: text.slice(i + 1, j) }, end: j + 1 };
      return null;
    }
    if (c === "*" || c === "_") {
      if (ch(i + 1) === c) {
        const j = upTo(c, i + 2);
        if (j > i + 2 && ch(j) === c && ch(j + 1) === c) return { token: { kind: "bold", text: text.slice(i + 2, j) }, end: j + 2 };
      }
      const j = upTo(c, i + 1);
      if (j > i + 1 && ch(j) === c) return { token: { kind: "italic", text: text.slice(i + 1, j) }, end: j + 1 };
      return null;
    }
    if (c === "[") {
      const j = upTo("]", i + 1);
      if (!(j > i + 1 && ch(j) === "]" && ch(j + 1) === "(")) return null;
      const k = urlEnd(j + 2);
      if (k > j + 2 && ch(k) === ")") return { token: { kind: "link", text: text.slice(i + 1, j), url: text.slice(j + 2, k) }, end: k + 1 };
    }
    return null;
  };

  let plainFrom = 0;
  let i = 0;
  while (i < text.length && tokens.length < MAX_INLINE_TOKENS) {
    const m = matchAt(i);
    if (!m) { i++; continue; }
    if (i > plainFrom) tokens.push({ kind: "text", text: text.slice(plainFrom, i) });
    tokens.push(m.token);
    i = m.end;
    plainFrom = i;
  }
  if (plainFrom < text.length) tokens.push({ kind: "text", text: text.slice(plainFrom) });
  return tokens;
}

/**
 * Blocks (list items count one each) a document renders as structure. Each
 * becomes native views; past this the rest of the file is shown as one plain
 * paragraph rather than tens of thousands of views.
 */
export const MAX_MARKDOWN_BLOCKS = 2_000;

export function parseMarkdown(text: string): MdBlock[] {
  const lines = text.split("\n");
  const blocks: MdBlock[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", inline: parseInline(paragraph.join(" ").trim()) });
      paragraph = [];
    }
  };

  let units = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (units + blocks.length >= MAX_MARKDOWN_BLOCKS) {
      flush();
      blocks.push({ kind: "paragraph", inline: [{ kind: "text", text: lines.slice(i).join("\n") }] });
      return blocks;
    }

    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      // An unclosed fence swallows to EOF - showing its content as code beats
      // rendering half a README through the emphasis rules.
      blocks.push({ kind: "code", text: body.join("\n"), lang: fence[1] || null });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(3, heading[1].length) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, inline: parseInline(heading[2].trim()) });
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      blocks.push({ kind: "hr" });
      continue;
    }

    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      i--;
      blocks.push({ kind: "quote", inline: parseInline(quote.join(" ").trim()) });
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/;
    const numbered = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || numbered.test(line)) {
      flush();
      const ordered = numbered.test(line);
      const marker = ordered ? numbered : bullet;
      const items: InlineToken[][] = [];
      while (i < lines.length && marker.test(lines[i]) && units + blocks.length < MAX_MARKDOWN_BLOCKS) {
        items.push(parseInline(marker.exec(lines[i++])![1].trim()));
        units++;
      }
      i--;
      blocks.push({ kind: "list", ordered, items });
      continue;
    }

    if (line.trim() === "") flush();
    else paragraph.push(line.trim());
  }
  flush();
  return blocks;
}
