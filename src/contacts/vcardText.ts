import { isValidEmail } from "@/lib/validationPolicy.generated";

/**
 * Text rules both vCard writers share: the editor (vcardFile.ts) and the
 * address-book backup (vcard.ts). Kept in one place so the two can never
 * disagree about what a written line may contain.
 */

/** RFC 6350 §3.2: a physical line is at most 75 octets, excluding the line break. */
export const FOLD_OCTETS = 75;

/** UTF-8 length of one code point. */
function utf8Octets(cp: number): number {
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/**
 * Make a string encodable as UTF-8 and free of stray control characters.
 *
 * An unpaired surrogate cannot be written as UTF-8 - the encoder would quietly
 * turn it into U+FFFD - so it is replaced here, deliberately. C0 controls
 * other than TAB, CR and LF, and DEL, have no place in a text value and are
 * dropped (CR and LF are handled by the escaper, which turns them into `\n`).
 */
function wellFormed(v: string): string {
  let out = "";
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = i + 1 < v.length ? v.charCodeAt(i + 1) : 0;
      if (n >= 0xdc00 && n <= 0xdfff) { out += v[i] + v[i + 1]; i++; } else out += "�";
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) { out += "�"; continue; }
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f) continue;
    out += v[i];
  }
  return out;
}

/**
 * Escape a text value (RFC 6350 §3.4, RFC 2426 §5). Backslash first. Every line
 * terminator - CRLF, a lone CR and a lone LF - becomes `\n`, so a value can
 * never end its own property and start another one, whichever splitter reads
 * the file.
 */
export function escapeText(v: string): string {
  return wellFormed(v)
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/**
 * A property name or parameter as written before the colon. These come from
 * the source file verbatim; one carrying a CR, LF or other control would break
 * the line, so those are dropped.
 */
export function safeToken(v: string): string {
  return wellFormed(v).replace(/[\r\n\t]/g, "");
}

/**
 * Fold a logical line at 75 UTF-8 octets, never inside a code point: the first
 * physical line holds up to 75 octets, each continuation a leading space plus
 * up to 74.
 */
export function foldLine(line: string, eol: string): string {
  const parts: string[] = [];
  let cur = "";
  let octets = 0;
  for (const ch of line) {
    const n = utf8Octets(ch.codePointAt(0) as number);
    if (octets + n > FOLD_OCTETS) {
      parts.push(cur);
      cur = " ";
      octets = 1;
    }
    cur += ch;
    octets += n;
  }
  parts.push(cur);
  return parts.join(eol);
}

/**
 * A line in quoted-printable, the way a vCard 2.1 file holds text beyond ASCII:
 * every byte that is not a plain character as =XX, and a "=" at the end of a
 * line that goes on in the next one. The bytes are UTF-8, so the head says so.
 */
export function quotedPrintableLine(prefix: string, value: string, eol: string): string {
  const [name, ...params] = prefix.split(";");
  const unsaid = /[\u0080-\uffff]/.test(value) && !params.some((p) => /^CHARSET="?UTF-8"?$/i.test(p));
  const head = unsaid ? [name, ...params.filter((p) => !/^CHARSET=/i.test(p)), "CHARSET=UTF-8"].join(";") : prefix;
  const lines: string[] = [];
  let cur = `${head}:`;
  for (const token of encodeURIComponent(wellFormed(value)).match(/%..|[^%]/g) ?? []) {
    if (cur.length + token.length > FOLD_OCTETS) {
      lines.push(cur);
      cur = "";
    }
    cur += token.replace("%", "=");
  }
  lines.push(cur);
  return lines.join(`=${eol}`);
}

/**
 * The mailto: URL for an EMAIL value from a contact card, or null when the value
 * is not exactly one valid address. The value comes from a file someone else
 * may have written, so `bob@example.com?bcc=x@evil.test` must not become a
 * composer with a hidden blind copy: anything that is not one address is
 * refused, and both halves are percent-encoded so `?`, `&`, `#` and `=` in a
 * (legal) local part stay part of the address.
 */
export function mailtoUrl(value: string): string | null {
  const address = value.trim();
  if (!isValidEmail(address)) return null;
  const at = address.lastIndexOf("@");
  return `mailto:${encodeURIComponent(address.slice(0, at))}@${encodeURIComponent(address.slice(at + 1))}`;
}
