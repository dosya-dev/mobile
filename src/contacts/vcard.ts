import { escapeText, foldLine } from "./vcardText";
import { labelOf, parseVCardFile, textParts, type RawCard, type RawLine } from "./vcardFile";

export interface ContactPhone { label: string; number: string }
export interface ContactEmail { label: string; address: string }

export interface NormalizedContact {
  name: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  phones: ContactPhone[];
  emails: ContactEmail[];
}

const CRLF = "\r\n";

/** A TYPE param token derived from a free-form label. */
function typeToken(label: string): string {
  const t = (label || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "-");
  return t || "OTHER";
}

function serializeOne(c: NormalizedContact): string {
  const lines: string[] = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `N:${escapeText(c.lastName ?? "")};${escapeText(c.firstName ?? "")};${escapeText(c.middleName ?? "")};;`,
    `FN:${escapeText(c.name)}`,
  ];
  for (const p of c.phones) lines.push(`TEL;TYPE=${typeToken(p.label)}:${escapeText(p.number)}`);
  for (const e of c.emails) lines.push(`EMAIL;TYPE=${typeToken(e.label)}:${escapeText(e.address)}`);
  lines.push("END:VCARD");
  return lines.map((l) => foldLine(l, CRLF)).join(CRLF);
}

export function serializeVCards(contacts: NormalizedContact[]): string {
  return contacts.map(serializeOne).join(CRLF) + CRLF;
}

/** Types that say how a number or address is carried, not which one it is. */
const PLAIN_TYPES = new Set(["internet", "pref", "voice"]);

/**
 * What a number or address is called. An iPhone and Google write a name of the
 * person's own on a line beside it that shares its group: item1.TEL and
 * item1.X-ABLabel. Apple wraps its built-in ones: _$!<Assistant>!$_
 */
function labelIn(card: RawCard, line: RawLine): string {
  const group = line.group?.toLowerCase();
  const own = group && card.lines.find((l) => l.name === "X-ABLABEL" && l.group?.toLowerCase() === group);
  const text = own ? own.value.trim().replace(/^_\$!<(.*)>!\$_$/, "$1") : "";
  return text || labelOf(line, PLAIN_TYPES);
}

/** A number as it is dialled. Version 4.0 may write it as a link: tel:+1-555-0100 */
function numberIn(line: RawLine): string {
  const isLink = line.params.some((p) => /^VALUE="?uri"?$/i.test(p));
  return isLink ? line.value.replace(/^tel:/i, "") : line.value;
}

/**
 * The contacts of a .vcf, reduced to what the address book is given. The file
 * is read by the same code the contact viewer uses, so a file another phone
 * exported gives the same numbers here as it shows there.
 */
export function parseVCards(vcf: string): NormalizedContact[] {
  return parseVCardFile(vcf).cards.map((card) => {
    const c: NormalizedContact = { name: "", phones: [], emails: [] };
    let org = "";
    for (const line of card.lines) {
      switch (line.name) {
        case "N": {
          const [last, first, middle] = textParts(line);
          if (last) c.lastName ??= last;
          if (first) c.firstName ??= first;
          if (middle) c.middleName ??= middle;
          break;
        }
        case "FN": c.name ||= line.value; break;
        case "ORG": org ||= textParts(line)[0]; break;
        case "TEL": {
          const number = numberIn(line);
          if (number.trim()) c.phones.push({ label: labelIn(card, line), number });
          break;
        }
        case "EMAIL":
          if (line.value.trim()) c.emails.push({ label: labelIn(card, line), address: line.value });
          break;
      }
    }
    if (!c.name) c.name = [c.firstName, c.middleName, c.lastName].filter(Boolean).join(" ") || org;
    return c;
  });
}
