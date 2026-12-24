import { parseVCardFile, serializeVCardFile, setDisplayName, setLineValue, contactView } from "./vcardFile";
import { parseVCards, serializeVCards } from "./vcard";
import { escapeText, foldLine, mailtoUrl, quotedPrintableLine } from "./vcardText";

const CRLF = "\r\n";
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const card = (body: string) => `BEGIN:VCARD${CRLF}VERSION:3.0${CRLF}${body}${CRLF}END:VCARD${CRLF}`;
const empty = () => parseVCardFile(card("FN:x"));
const fnIndex = (t: string) => parseVCardFile(t).cards[0].lines.findIndex((l) => l.name === "FN");
/** What a lenient reader that splits on any CR or LF would see as property names. */
const propertiesOf = (vcf: string) =>
  vcf.split(/\r\n|\n|\r/).filter((l) => l && !/^[ \t]/.test(l)).map((l) => l.slice(0, l.indexOf(":")));
const octets = (s: string) => Buffer.byteLength(s, "utf8");

describe("vCard folding by UTF-8 octets (Strix #42)", () => {
  it("never splits a surrogate pair when folding a long non-BMP name", () => {
    const name = "\u{1F468}‍\u{1F469}‍\u{1F467} ".repeat(40);
    const out = serializeVCardFile(setDisplayName(empty(), 0, name));
    expect(LONE_SURROGATE.test(out)).toBe(false);
    // ...and the name reads back exactly as entered.
    expect(contactView(parseVCardFile(out).cards[0]).displayName).toBe(name);
  });

  it("keeps every physical line within 75 octets for three-byte characters", () => {
    const out = serializeVCardFile(setDisplayName(empty(), 0, "漢".repeat(80)));
    for (const line of out.split(CRLF)) expect(octets(line)).toBeLessThanOrEqual(75);
  });

  it("round-trips mixed ASCII, two-, three- and four-byte text within the limit", () => {
    const pieces = ["a", "é", "漢", "\u{1F600}", " ", "z"];
    for (let seed = 1; seed <= 40; seed++) {
      let v = "";
      for (let i = 0; i < 30 + seed * 5; i++) v += pieces[(i * seed + seed) % pieces.length];
      const folded = foldLine(`FN:${v}`, CRLF);
      for (const line of folded.split(CRLF)) expect(octets(line)).toBeLessThanOrEqual(75);
      expect(LONE_SURROGATE.test(folded)).toBe(false);
      const out = serializeVCardFile(setDisplayName(empty(), 0, v));
      expect(contactView(parseVCardFile(out).cards[0]).displayName).toBe(v);
    }
  });

  it("the backup serializer folds by the same rule", () => {
    const name = "\u{1F600}".repeat(60);
    const out = serializeVCards([{ name, phones: [], emails: [] }]);
    for (const line of out.split(CRLF)) expect(octets(line)).toBeLessThanOrEqual(75);
    expect(parseVCards(out)[0].name).toBe(name);
  });

  it("replaces an unpaired surrogate deliberately instead of emitting it", () => {
    expect(escapeText("a\uD83Db")).toBe("a�b");
  });
});

describe("vCard escaping of CR and control characters (Strix #46)", () => {
  it("CONTROL: a newline in an edited value is escaped and stays one property", () => {
    const src = card("FN:Bob");
    const out = serializeVCardFile(setLineValue(parseVCardFile(src), 0, fnIndex(src), "Bob\nX-EVIL:1"));
    expect(propertiesOf(out)).not.toContain("X-EVIL");
  });

  it("a carriage return in an edited value cannot become a new property", () => {
    const src = card("FN:Bob");
    const out = serializeVCardFile(setLineValue(parseVCardFile(src), 0, fnIndex(src), "Bob\rX-EVIL:1"));
    expect(propertiesOf(out)).not.toContain("X-EVIL");
    expect(out).toContain("FN:Bob\\nX-EVIL:1");
  });

  it("a lone CR that survives parseVCards is not re-emitted by serializeVCards", () => {
    const evil = `BEGIN:VCARD${CRLF}VERSION:3.0${CRLF}FN:John\rX-EVIL:1${CRLF}TEL;TYPE=CELL:555${CRLF}END:VCARD${CRLF}`;
    const out = serializeVCards(parseVCards(evil));
    expect(propertiesOf(out)).not.toContain("X-EVIL");
    expect(out).not.toMatch(/\r(?!\n)/);
  });

  it("drops NUL, VT, FF, other C0 controls and DEL", () => {
    expect(escapeText("a\u0000b\u000Bc\u000Cd\u001Fe\u007Ff\tg")).toBe("abcdef\tg");
  });

  it("escapes per RFC 6350: backslash, newline, comma, semicolon", () => {
    expect(escapeText("a\\b\r\nc,d;e")).toBe("a\\\\b\\nc\\,d\\;e");
  });

  it("a CR smuggled into a parameter of an edited line is dropped", () => {
    const src = card("EMAIL;TYPE=HOME\rX-EVIL=1:a@b.co");
    const doc = parseVCardFile(src);
    const idx = doc.cards[0].lines.findIndex((l) => l.name === "EMAIL");
    const out = serializeVCardFile(setLineValue(doc, 0, idx, "c@d.co"));
    expect(out).not.toMatch(/\r(?!\n)/);
  });
});

describe("quoted-printable lines", () => {
  const written = (value: string) => quotedPrintableLine("FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE", value, CRLF);

  it("a newline, a control character or half a character cannot break the line", () => {
    expect(written("a\ud83d b\r\nX-EVIL:1\u0000")).toBe(
      "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:a=EF=BF=BD=20b=0D=0AX-EVIL=3A1",
    );
  });

  it("goes on in the next line without cutting a byte in two", () => {
    for (let n = 0; n < 40; n++) {
      const lines = written("x".repeat(n) + "\u6f22".repeat(30)).split(CRLF);
      lines.forEach((line, i) => {
        expect(octets(line)).toBeLessThanOrEqual(76);
        expect(line).toMatch(i < lines.length - 1 ? /^(.*:)?([^=]|=[0-9A-F]{2})*=$/ : /^(.*:)?([^=]|=[0-9A-F]{2})*$/);
      });
    }
  });
});

describe("mailto from a shared contact card (Strix #43)", () => {
  it("refuses an address carrying mailto query parameters", () => {
    expect(mailtoUrl("bob@example.com?bcc=attacker@evil.test")).toBeNull();
    expect(mailtoUrl("bob@example.com?bcc=attacker@evil.test&body=seeded")).toBeNull();
    expect(mailtoUrl("not-an-address at all ?to=x@evil.test")).toBeNull();
    expect(mailtoUrl("a@b.co,c@evil.test")).toBeNull();
    expect(mailtoUrl("")).toBeNull();
  });

  it("opens a plain address", () => {
    expect(mailtoUrl(" bob@example.com ")).toBe("mailto:bob@example.com");
  });

  it("percent-encodes a legal local part so it cannot start a query", () => {
    const url = mailtoUrl("a?bcc=x&body=y@example.com");
    expect(url).toBe("mailto:a%3Fbcc%3Dx%26body%3Dy@example.com");
    expect(url).not.toContain("?");
    expect(url).not.toContain("&");
  });
});
