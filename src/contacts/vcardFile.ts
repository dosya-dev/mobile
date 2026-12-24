/**
 * A LOSSLESS vCard document model, for editing a .vcf the user already owns.
 *
 * The existing parser in ./vcard.ts is deliberately lossy: it understands N /
 * FN / TEL / EMAIL and drops everything else, which is fine for its job
 * (turning a phone's address book into a backup file and back). It is NOT
 * fine for an editor. Round-tripping a real address book through it would
 * silently delete ORG, ADR, NOTE, BDAY, URL, embedded PHOTO blobs, and every
 * vendor extension - and then save the result over the user's file.
 *
 * So this module keeps every logical line's ORIGINAL text, still folded,
 * exactly as it arrived. Serialization re-emits that text verbatim for any
 * line the user did not touch; only a line marked dirty is re-encoded. A
 * 200-line base64 PHOTO the UI never exposes therefore comes back byte for
 * byte identical.
 */

/**
 * Files above this are not parsed. Parsing is synchronous and a vCard export
 * carrying contact photos grows fast - a 20MB address book would block the JS
 * thread for seconds. Callers fall back to a plain-text preview instead.
 */
import { foldForMatch } from "@/lib/fold";
import { t } from "@/lib/i18n";
import { escapeText, foldLine, quotedPrintableLine, safeToken } from "./vcardText";

export const MAX_VCF_PARSE_BYTES = 5 * 1024 * 1024;

export interface RawLine {
  /** The logical line as it stands in the file, folds and line end included. Authoritative while `dirty` is false. */
  raw: string;
  /** Property name, upper-cased and without its group (FN, TEL, PHOTO, X-VENDOR-THING). */
  name: string;
  /** The group in front of the name, as written ("item1" in item1.TEL). Ties a row to its X-ABLabel line. */
  group?: string;
  /** Everything between the name and the colon, split on ";" (e.g. ["TYPE=CELL"]). */
  params: string[];
  /** Unescaped value. Only meaningful for text properties the UI edits. */
  value: string;
  /** Set once the value has been changed; drives re-encoding on serialize. */
  dirty: boolean;
}

export interface RawCard {
  /** From BEGIN to END. A card whose END is missing ends where the next one begins. */
  lines: RawLine[];
  /** What follows the card up to the next one: blank lines, junk, or the rest of a contact that holds this one. */
  tail: string;
}

export interface VCardDoc {
  /** The file's own terminator, preserved so an LF file doesn't silently become CRLF. */
  eol: "\r\n" | "\n" | "\r";
  /** What stands above the first card. */
  lead: string;
  cards: RawCard[];
}

export interface ContactField {
  /** Index into the card's `lines`, so an edit targets the exact line it came from. */
  lineIndex: number;
  label: string;
  value: string;
}

export interface ContactView {
  displayName: string;
  org: string;
  phones: ContactField[];
  emails: ContactField[];
  /** How many properties exist that the UI does not surface - shown so the user knows they are preserved. */
  hiddenCount: number;
}

// ── decoding ────────────────────────────────────────────────────────────────

function unescapeText(v: string): string {
  let out = "";
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === "\\" && i + 1 < v.length) {
      const n = v[++i];
      out += n === "n" || n === "N" ? "\n" : n;
    } else {
      out += c;
    }
  }
  return out;
}

/** The encodings a vCard 2.1 parameter may name without saying "ENCODING=". */
const BARE_ENCODING = /^(QUOTED-PRINTABLE|BASE64|[78]BIT)$/i;

/** The line end a piece of the file closes with, "" for the last line of a file that has none. */
function lineEnd(raw: string): string {
  return /(?:\r?\r?\n|\r)$/.exec(raw)?.[0] ?? "";
}

/** The colon that ends the head of a line: the first one that is not inside a quoted parameter. */
function headEnd(line: string): number {
  const first = line.indexOf(":");
  if (!line.slice(0, first + 1).includes('"')) return first;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) return i;
  }
  return first;
}

/** The name and the parameters. A quoted one may hold a semicolon; a quote that never closes is just a character. */
function splitHead(head: string): string[] {
  const out: string[] = [];
  let quoted = false;
  for (const part of head.split(";")) {
    if (quoted) out[out.length - 1] += `;${part}`;
    else out.push(part);
    if (part.split('"').length % 2 === 0) quoted = !quoted;
  }
  return quoted ? head.split(";") : out;
}

/** Android writes text beyond ASCII this way (vCard 2.1). */
function isQuotedPrintable(line: string): boolean {
  return /;(ENCODING=)?QUOTED-PRINTABLE[;:]/i.test(line.slice(0, headEnd(line) + 1));
}

function decodeQuotedPrintable(v: string): string {
  return v
    .replace(/=$/, "")
    .replace(/(=[0-9A-F]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run.replace(/=/g, "%"));
      } catch {
        // Not UTF-8. Older phones wrote one byte per letter.
        return run.replace(/=(..)/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      }
    })
    .replace(/\r\n?/g, "\n");
}

/**
 * Strip fold continuations to get the logical content of a folded line. A
 * quoted-printable line is broken with a "=" at the end instead, and what
 * follows counts from its first character.
 */
function unfoldOne(raw: string): string {
  const quoted = isQuotedPrintable(raw);
  const parts = raw.slice(0, raw.length - lineEnd(raw).length).split(/\r?\r?\n|\r/);
  const broken = (i: number) => quoted && i >= 0 && i < parts.length - 1 && parts[i].endsWith("=");
  return parts
    .map((part, i) => (i === 0 || broken(i - 1) ? part : part.replace(/^[ \t]/, "")))
    .map((part, i) => (broken(i) ? part.slice(0, -1) : part))
    .join("");
}

function decodeLine(raw: string): RawLine {
  const logical = unfoldOne(raw);
  const colon = headEnd(logical);
  if (colon < 0) return { raw, name: "", params: [], value: "", dirty: false };
  const segs = splitHead(logical.slice(0, colon));
  const dot = segs[0].indexOf(".");
  const value = unescapeText(logical.slice(colon + 1));
  return {
    raw,
    name: segs[0].slice(dot + 1).toUpperCase(),
    ...(dot < 0 ? {} : { group: segs[0].slice(0, dot) }),
    params: segs.slice(1),
    value: isQuotedPrintable(logical) ? decodeQuotedPrintable(value) : value,
    dirty: false,
  };
}

/** The parts of a structured value such as N or ORG. A separator that is escaped belongs to the text. */
export function textParts(line: RawLine): string[] {
  const logical = unfoldOne(line.raw);
  const text = logical.slice(headEnd(logical) + 1);
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === ";") {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  const quoted = isQuotedPrintable(logical);
  return parts.map(unescapeText).map((part) => (quoted ? decodeQuotedPrintable(part) : part));
}

/** Re-encode a dirty line from its decoded parts, preserving group, name, params and line end. */
function encodeLine(line: RawLine, fileEol: string): string {
  const end = line.raw ? lineEnd(line.raw) : fileEol;
  const eol = end || fileEol;
  // Only ever applied to lines the user edited - untouched lines keep whatever
  // folding the source file used, even if that folding was unusual.
  const name = line.group ? `${line.group}.${line.name}` : line.name;
  const prefix = [name, ...line.params].map(safeToken).join(";");
  return isQuotedPrintable(`${prefix}:`)
    ? quotedPrintableLine(prefix, line.value, eol) + end
    : foldLine(`${prefix}:${escapeText(line.value)}`, eol) + end;
}

/**
 * Group physical lines into logical ones, keeping the fold characters and the
 * line ends in place. A continuation is any line starting with a space or tab,
 * and whatever follows a quoted-printable line that breaks off with "=" -
 * except the edge of a card, so a cut-off line cannot swallow the next contact.
 */
function toLogicalLines(text: string, eol: string): string[] {
  const out: string[][] = [];
  let quoted = false;
  let last = "";
  // A CR alone ends a line only in a file that has no other line ends.
  for (const raw of text.match(eol === "\r" ? /[^\r]*\r|[^\r]+$/g : /[^\n]*\n|[^\n]+$/g) ?? []) {
    const line = raw.slice(0, raw.length - lineEnd(raw).length);
    const broken = quoted && last.endsWith("=") && !/^\s*(BEGIN|END):VCARD\s*$/i.test(line);
    if ((line.startsWith(" ") || line.startsWith("\t") || broken) && out.length > 0) {
      out[out.length - 1].push(raw);
    } else {
      out.push([raw]);
      quoted = isQuotedPrintable(line);
    }
    last = line;
  }
  return out.map((parts) => parts.join(""));
}

export function parseVCardFile(text: string): VCardDoc {
  // A single CRLF anywhere is enough to call the file CRLF: mixed terminators
  // are malformed either way, and CRLF is what the spec requires, so it is the
  // safer guess for a line this module adds.
  const eol = text.includes("\r\n") ? "\r\n" : text.includes("\r") && !text.includes("\n") ? "\r" : "\n";
  const doc: VCardDoc = { eol, lead: "", cards: [] };

  let cur: RawCard | null = null;
  const outside = (raw: string) => {
    if (doc.cards.length > 0) doc.cards[doc.cards.length - 1].tail += raw;
    else doc.lead += raw;
  };
  // A card whose END is missing is still a contact, unless there is nothing in
  // it. Its END is not made up: a save changes what was edited and no more.
  const closeUnended = () => {
    if (cur?.lines.some((l, i) => i > 0 && l.name)) doc.cards.push(cur);
    else cur?.lines.forEach((l) => outside(l.raw));
    cur = null;
  };
  for (const raw of toLogicalLines(text, eol)) {
    const upper = unfoldOne(raw).trim().toUpperCase();
    if (upper === "BEGIN:VCARD") {
      closeUnended();
      // Named here: a byte order mark may stand in front of it.
      cur = { lines: [{ ...decodeLine(raw), name: "BEGIN" }], tail: "" };
    } else if (cur === null) {
      outside(raw);
    } else if (upper === "END:VCARD") {
      cur.lines.push({ ...decodeLine(raw), name: "END" });
      doc.cards.push(cur);
      cur = null;
    } else {
      // Blank lines too: in a 2.1 file one of them ends a photo. They have no
      // name, so nothing shows or counts them.
      cur.lines.push(decodeLine(raw));
    }
  }
  closeUnended();
  return doc;
}

export function serializeVCardFile(doc: VCardDoc): string {
  const out = [doc.lead];
  for (const card of doc.cards) {
    for (const line of card.lines) out.push(line.dirty ? encodeLine(line, doc.eol) : line.raw);
    out.push(card.tail);
  }
  return out.join("");
}

// ── reading ─────────────────────────────────────────────────────────────────

/** The TYPE param, lower-cased, for display next to a phone or email. One in `plain` counts only when there is no other. */
export function labelOf(line: RawLine, plain: ReadonlySet<string> = new Set()): string {
  let spare = "";
  for (const p of line.params) {
    const eq = p.indexOf("=");
    // vCard 2.1 writes the type on its own: TEL;CELL
    const k = eq >= 0 ? p.slice(0, eq).toUpperCase() : BARE_ENCODING.test(p) ? "ENCODING" : "TYPE";
    const v = p.slice(eq + 1);
    if (k !== "TYPE" || !v) continue;
    // TYPE=HOME,VOICE is common; the first token is the useful one.
    const types = v.replace(/^"(.*)"$/, "$1").toLowerCase().split(",");
    const type = types.find((x) => !plain.has(x));
    if (type) return type;
    spare ||= types[0];
  }
  return spare || "other";
}

/** Properties the editor surfaces. Everything else is preserved but not shown. */
const SHOWN = new Set(["BEGIN", "END", "VERSION", "FN", "N", "TEL", "EMAIL", "ORG"]);

function nameFromN(value: string): string {
  // N is structured: Family;Given;Middle;Prefix;Suffix
  const [family = "", given = ""] = value.split(";");
  return [given, family].filter(Boolean).join(" ").trim();
}

export function contactView(card: RawCard): ContactView {
  let fn = "";
  let n = "";
  let org = "";
  const phones: ContactField[] = [];
  const emails: ContactField[] = [];
  let hiddenCount = 0;

  card.lines.forEach((line, lineIndex) => {
    switch (line.name) {
      // A card may hold more than one. The first is the one a rename writes.
      case "FN": fn ||= line.value; break;
      case "N": n ||= nameFromN(line.value); break;
      case "ORG": org = line.value.split(";")[0] ?? ""; break;
      case "TEL": phones.push({ lineIndex, label: labelOf(line), value: line.value }); break;
      case "EMAIL": emails.push({ lineIndex, label: labelOf(line), value: line.value }); break;
      default:
        if (line.name && !SHOWN.has(line.name)) hiddenCount++;
    }
  });

  return { displayName: fn || n || t("common.label.noName"), org, phones, emails, hiddenCount };
}

/** Case-insensitive substring match across the fields a user would search by. */
export function matchesQuery(view: ContactView, query: string): boolean {
  const q = foldForMatch(query.trim());
  if (!q) return true;
  if (foldForMatch(view.displayName).includes(q)) return true;
  if (foldForMatch(view.org).includes(q)) return true;
  // Digits-only comparison for phones, so "555 0100" finds "+1-555-0100".
  const qDigits = q.replace(/\D/g, "");
  for (const p of view.phones) {
    if (foldForMatch(p.value).includes(q)) return true;
    if (qDigits.length >= 3 && p.value.replace(/\D/g, "").includes(qDigits)) return true;
  }
  return view.emails.some((e) => foldForMatch(e.value).includes(q));
}

// ── editing ─────────────────────────────────────────────────────────────────
//
// All of these return a NEW document; nothing mutates in place, so React state
// updates behave and an unsaved edit can be discarded by dropping the value.

function mapCard(doc: VCardDoc, cardIndex: number, fn: (card: RawCard) => RawCard): VCardDoc {
  return { ...doc, cards: doc.cards.map((c, i) => (i === cardIndex ? fn(c) : c)) };
}

/** Change one line's value. The line keeps its name and params. */
export function setLineValue(doc: VCardDoc, cardIndex: number, lineIndex: number, value: string): VCardDoc {
  return mapCard(doc, cardIndex, (card) => ({
    ...card,
    lines: card.lines.map((l, i) => (i === lineIndex ? { ...l, value, dirty: true } : l)),
  }));
}

/**
 * Rename a contact. FN is the display name and is what gets written; an N line,
 * if present, is left alone - it is structured (family/given/middle), and
 * splitting a free-text name back into components guesses wrong often enough
 * (compound surnames, non-Western orders) that leaving the original intact is
 * the better failure mode.
 */
export function setDisplayName(doc: VCardDoc, cardIndex: number, name: string): VCardDoc {
  const card = doc.cards[cardIndex];
  if (!card) return doc;
  const fnIndex = card.lines.findIndex((l) => l.name === "FN");
  if (fnIndex >= 0) return setLineValue(doc, cardIndex, fnIndex, name);
  return addLine(doc, cardIndex, "FN", [], name);
}

/** Append a property before END:VCARD, or before the contact this one holds (AGENT) or ends at. */
export function addLine(doc: VCardDoc, cardIndex: number, name: string, params: string[], value: string): VCardDoc {
  return mapCard(doc, cardIndex, (card) => {
    const line: RawLine = { raw: "", name, params, value, dirty: true };
    const last = card.lines.length - 1;
    const at = card.lines[last].name === "END" || card.lines[last].name === "AGENT" ? last : last + 1;
    // The line above has to end first: the last one of a file may have no line
    // end, and a quoted-printable one that was cut off would take the new line
    // for its own rest. An empty line ends that one.
    const above = card.lines.slice(0, at).map((l, i) => {
      if (i !== at - 1 || !l.raw) return l;
      const end = lineEnd(l.raw);
      const text = l.raw.slice(0, l.raw.length - end.length);
      const broken = isQuotedPrintable(l.raw) && text.endsWith("=");
      return { ...l, raw: text + (end || doc.eol) + (broken ? end || doc.eol : "") };
    });
    return { ...card, lines: [...above, line, ...card.lines.slice(at)] };
  });
}

/** Remove a line, and with it the X-ABLabel line that named it, unless that still names another. */
export function removeLine(doc: VCardDoc, cardIndex: number, lineIndex: number): VCardDoc {
  return mapCard(doc, cardIndex, (card) => {
    const group = card.lines[lineIndex]?.group?.toLowerCase();
    const left = card.lines.filter((_, i) => i !== lineIndex);
    const inGroup = left.filter((l) => group && l.group?.toLowerCase() === group);
    const orphaned = inGroup.every((l) => l.name === "X-ABLABEL") ? inGroup : [];
    return { ...card, lines: left.filter((l) => !orphaned.includes(l)) };
  });
}

/** A TYPE token derived from a free-form label, matching vcard.ts's serializer. */
export function typeToken(label: string): string {
  const t = (label || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "-");
  return t || "OTHER";
}

export function addPhone(doc: VCardDoc, cardIndex: number, label: string, value: string): VCardDoc {
  return addLine(doc, cardIndex, "TEL", [`TYPE=${typeToken(label)}`], value);
}

export function addEmail(doc: VCardDoc, cardIndex: number, label: string, value: string): VCardDoc {
  return addLine(doc, cardIndex, "EMAIL", [`TYPE=${typeToken(label)}`], value);
}

/** Remove a contact. The text behind it is not its own, so that stays in its place. */
export function removeCard(doc: VCardDoc, cardIndex: number): VCardDoc {
  const { tail } = doc.cards[cardIndex] ?? { tail: "" };
  return {
    ...doc,
    lead: cardIndex === 0 ? doc.lead + tail : doc.lead,
    cards: doc.cards
      .map((c, i) => (i === cardIndex - 1 ? { ...c, tail: c.tail + tail } : c))
      .filter((_, i) => i !== cardIndex),
  };
}

/** A minimal, valid new card. Version 3.0 matches what vcard.ts writes. */
export function addCard(doc: VCardDoc, name: string): VCardDoc {
  const line = (n: string, value: string, params: string[] = []): RawLine =>
    ({ raw: "", name: n, params, value, dirty: true });
  const text = serializeVCardFile(doc);
  const start = text && !lineEnd(text) ? doc.eol : "";
  const card: RawCard = {
    lines: [
      { raw: `${start}BEGIN:VCARD${doc.eol}`, name: "BEGIN", params: [], value: "VCARD", dirty: false },
      line("VERSION", "3.0"),
      line("FN", name),
      { raw: `END:VCARD${doc.eol}`, name: "END", params: [], value: "VCARD", dirty: false },
    ],
    tail: "",
  };
  return { ...doc, cards: [...doc.cards, card] };
}
