import {
  addCard, addEmail, addPhone, contactView, matchesQuery, parseVCardFile,
  removeCard, removeLine, serializeVCardFile, setDisplayName, setLineValue,
} from "./vcardFile";

/**
 * A card carrying everything the editor does NOT surface: org, structured
 * address, note with escapes, birthday, url, a vendor extension, and a folded
 * base64 photo. Editing a phone number must not disturb one byte of it.
 */
const RICH = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Lovelace;Ada;;;",
  "FN:Ada Lovelace",
  "ORG:Analytical Engines;Research",
  "TITLE:Mathematician",
  "TEL;TYPE=CELL:+1-555-0100",
  "TEL;TYPE=HOME:+1-555-0142",
  "EMAIL;TYPE=WORK:ada@example.com",
  "ADR;TYPE=HOME:;;12 Baker St;London;;NW1;UK",
  "BDAY:1815-12-10",
  "URL:https://example.com/ada",
  "NOTE:Wrote the first algorithm\\, in 1843\\; see the notes.",
  "X-VENDOR-FLAG:keep-me",
  "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJ",
  " CQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/",
  " 2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy",
  "END:VCARD",
].join("\r\n") + "\r\n";

const TWO_CARDS = [
  "BEGIN:VCARD", "VERSION:3.0", "FN:Ada Lovelace", "TEL;TYPE=CELL:555-0100", "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0", "FN:Adam Smith", "EMAIL;TYPE=HOME:adam@example.com", "END:VCARD",
].join("\r\n") + "\r\n";

describe("parse / serialize fidelity", () => {
  it("round-trips an untouched file byte for byte", () => {
    expect(serializeVCardFile(parseVCardFile(RICH))).toBe(RICH);
  });

  it("preserves every unsurfaced property when a phone is edited", () => {
    // The reason this module exists. vcard.ts's parser understands only
    // N/FN/TEL/EMAIL, so a parse-edit-serialize through it would delete the
    // org, address, note, birthday, url, vendor flag and photo below - and
    // then save that over the user's file.
    const doc = parseVCardFile(RICH);
    const view = contactView(doc.cards[0]);
    const cell = view.phones.find((p) => p.label === "cell")!;
    const out = serializeVCardFile(setLineValue(doc, 0, cell.lineIndex, "+1-555-0199"));

    expect(out).toContain("TEL;TYPE=CELL:+1-555-0199");
    expect(out).not.toContain("555-0100");
    for (const preserved of [
      "ORG:Analytical Engines;Research",
      "TITLE:Mathematician",
      "ADR;TYPE=HOME:;;12 Baker St;London;;NW1;UK",
      "BDAY:1815-12-10",
      "URL:https://example.com/ada",
      "NOTE:Wrote the first algorithm\\, in 1843\\; see the notes.",
      "X-VENDOR-FLAG:keep-me",
      "TEL;TYPE=HOME:+1-555-0142",
    ]) {
      expect(out).toContain(preserved);
    }
  });

  it("keeps a folded base64 photo folded exactly as it arrived", () => {
    // Re-folding at our own boundaries would still be a valid vCard, but it
    // rewrites bytes we have no business touching - and any deviation here
    // means the "untouched lines are verbatim" guarantee is not real.
    const doc = parseVCardFile(RICH);
    const out = serializeVCardFile(setDisplayName(doc, 0, "Ada B. Lovelace"));
    const photoBlock = RICH.slice(RICH.indexOf("PHOTO;"), RICH.indexOf("END:VCARD"));
    expect(out).toContain(photoBlock.trimEnd());
  });

  it("preserves an LF-only file's line endings", () => {
    const lf = RICH.replace(/\r\n/g, "\n");
    const doc = parseVCardFile(lf);
    expect(doc.eol).toBe("\n");
    const out = serializeVCardFile(setDisplayName(doc, 0, "Ada L"));
    expect(out).not.toContain("\r\n");
    expect(out).toContain("FN:Ada L");
  });

  it("keeps CRLF for a CRLF file", () => {
    expect(parseVCardFile(RICH).eol).toBe("\r\n");
    expect(serializeVCardFile(parseVCardFile(RICH))).toContain("\r\n");
  });

  it("re-escapes separators in an edited value", () => {
    const doc = parseVCardFile(TWO_CARDS);
    const out = serializeVCardFile(setDisplayName(doc, 0, "Lovelace, Ada; the first"));
    expect(out).toContain("FN:Lovelace\\, Ada\\; the first");
  });

  it("unescapes values for display", () => {
    const view = contactView(parseVCardFile(RICH).cards[0]);
    expect(view.displayName).toBe("Ada Lovelace");
    expect(view.org).toBe("Analytical Engines");
  });

  it("folds a long edited value but leaves short ones alone", () => {
    const doc = parseVCardFile(TWO_CARDS);
    const long = "x".repeat(200);
    const out = serializeVCardFile(setDisplayName(doc, 0, long));
    const folded = out.split("\r\n").filter((l) => l.startsWith(" "));
    expect(folded.length).toBeGreaterThan(0);
    // Round-tripping the folded output must give the value back intact.
    expect(contactView(parseVCardFile(out).cards[0]).displayName).toBe(long);
  });

  it("handles an empty file without producing a stray terminator", () => {
    expect(serializeVCardFile(parseVCardFile(""))).toBe("");
  });

  it("shows an unterminated final card and leaves it as it is", () => {
    const truncated = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\n";
    const doc = parseVCardFile(truncated);
    expect(doc.cards).toHaveLength(1);
    expect(serializeVCardFile(doc)).toBe(truncated);
  });
});

describe("contactView", () => {
  it("projects the fields the editor surfaces", () => {
    const view = contactView(parseVCardFile(RICH).cards[0]);
    expect(view.phones.map((p) => [p.label, p.value])).toEqual([
      ["cell", "+1-555-0100"],
      ["home", "+1-555-0142"],
    ]);
    expect(view.emails).toEqual([{ lineIndex: expect.any(Number), label: "work", value: "ada@example.com" }]);
  });

  it("counts preserved-but-hidden properties so the user knows they survive", () => {
    // TITLE, ADR, BDAY, URL, NOTE, X-VENDOR-FLAG, PHOTO
    expect(contactView(parseVCardFile(RICH).cards[0]).hiddenCount).toBe(7);
  });

  it("falls back to N when FN is absent, then to a placeholder", () => {
    const noFn = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Hopper;Grace;;;\r\nEND:VCARD\r\n";
    expect(contactView(parseVCardFile(noFn).cards[0]).displayName).toBe("Grace Hopper");
    const bare = "BEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD\r\n";
    expect(contactView(parseVCardFile(bare).cards[0]).displayName).toBe("(no name)");
  });

  it("takes the first token of a multi-value TYPE param", () => {
    const multi = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:X\r\nTEL;TYPE=HOME,VOICE:555\r\nEND:VCARD\r\n";
    expect(contactView(parseVCardFile(multi).cards[0]).phones[0].label).toBe("home");
  });
});

describe("matchesQuery", () => {
  const view = contactView(parseVCardFile(RICH).cards[0]);

  it("matches name, org, email and phone, case-insensitively", () => {
    expect(matchesQuery(view, "ada")).toBe(true);
    expect(matchesQuery(view, "LOVELACE")).toBe(true);
    expect(matchesQuery(view, "analytical")).toBe(true);
    expect(matchesQuery(view, "ada@example")).toBe(true);
    expect(matchesQuery(view, "0142")).toBe(true);
  });

  it("matches a phone typed with different punctuation", () => {
    expect(matchesQuery(view, "555 0100")).toBe(true);
    expect(matchesQuery(view, "(555) 0100")).toBe(true);
  });

  it("does not match unrelated text, and an empty query matches everything", () => {
    expect(matchesQuery(view, "babbage")).toBe(false);
    expect(matchesQuery(view, "")).toBe(true);
    expect(matchesQuery(view, "   ")).toBe(true);
  });

  it("does not let a one-digit query match every phone number", () => {
    // Digit-stripped comparison needs a floor, or "1" matches almost anything.
    expect(matchesQuery(view, "9")).toBe(false);
  });
});

describe("editing", () => {
  it("adds a phone and an email to an existing card", () => {
    let doc = parseVCardFile(TWO_CARDS);
    doc = addPhone(doc, 0, "work", "555-0177");
    doc = addEmail(doc, 0, "home", "ada@home.example");
    const out = serializeVCardFile(doc);
    expect(out).toContain("TEL;TYPE=WORK:555-0177");
    expect(out).toContain("EMAIL;TYPE=HOME:ada@home.example");
    // Appended before END, not after it, or the card is malformed.
    expect(out.indexOf("TEL;TYPE=WORK")).toBeLessThan(out.indexOf("END:VCARD"));
  });

  it("removes a single field without touching the rest of the card", () => {
    const doc = parseVCardFile(TWO_CARDS);
    const phone = contactView(doc.cards[0]).phones[0];
    const out = serializeVCardFile(removeLine(doc, 0, phone.lineIndex));
    expect(out).not.toContain("555-0100");
    expect(out).toContain("FN:Ada Lovelace");
    expect(out).toContain("FN:Adam Smith");
  });

  it("removes a whole contact and leaves the others intact", () => {
    const out = serializeVCardFile(removeCard(parseVCardFile(TWO_CARDS), 0));
    expect(out).not.toContain("Ada Lovelace");
    expect(out).toContain("FN:Adam Smith");
    expect(out.match(/BEGIN:VCARD/g)).toHaveLength(1);
  });

  it("adds a new contact as a valid card", () => {
    const out = serializeVCardFile(addCard(parseVCardFile(TWO_CARDS), "Grace Hopper"));
    expect(out.match(/BEGIN:VCARD/g)).toHaveLength(3);
    expect(out).toContain("FN:Grace Hopper");
    const reparsed = parseVCardFile(out);
    expect(contactView(reparsed.cards[2]).displayName).toBe("Grace Hopper");
  });

  it("adds FN to a card that has none rather than silently doing nothing", () => {
    const noFn = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Hopper;Grace;;;\r\nEND:VCARD\r\n";
    const out = serializeVCardFile(setDisplayName(parseVCardFile(noFn), 0, "Grace H"));
    expect(out).toContain("FN:Grace H");
  });

  it("never mutates the input document", () => {
    const doc = parseVCardFile(TWO_CARDS);
    const before = serializeVCardFile(doc);
    setDisplayName(doc, 0, "Changed");
    addPhone(doc, 0, "work", "555");
    removeCard(doc, 0);
    expect(serializeVCardFile(doc)).toBe(before);
  });

  it("ignores an out-of-range card index instead of throwing", () => {
    const doc = parseVCardFile(TWO_CARDS);
    expect(serializeVCardFile(setDisplayName(doc, 99, "X"))).toBe(TWO_CARDS);
  });
});

/** What an iPhone writes: a row with a label of its own is a group of two lines. */
const GROUPED = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Lovelace;Ada;;;",
  "FN:Ada Lovelace",
  "TEL;type=CELL;type=VOICE;type=pref:+1 555 0100",
  "item1.TEL;type=pref:+1 555 0199",
  "item1.X-ABLabel:Summer house",
  "Item2.email;type=INTERNET:ada@club.example",
  "Item2.X-ABLabel:Chess club",
  "item3.ADR;type=HOME:;;12 Baker St;London;;NW1;UK",
  "item3.X-ABADR:gb",
  "END:VCARD",
].join("\r\n") + "\r\n";

describe("lines with a group", () => {
  it("shows the phones and emails among them", () => {
    const view = contactView(parseVCardFile(GROUPED).cards[0]);
    expect(view.phones.map((p) => p.value)).toEqual(["+1 555 0100", "+1 555 0199"]);
    expect(view.emails.map((e) => e.value)).toEqual(["ada@club.example"]);
    // The two labels, the address and its country code.
    expect(view.hiddenCount).toBe(4);
  });

  it("shows and renames a contact whose name is one of them", () => {
    const card = GROUPED.replace("FN:Ada", "item4.FN:Ada");
    const doc = parseVCardFile(card);
    expect(contactView(doc.cards[0]).displayName).toBe("Ada Lovelace");
    expect(serializeVCardFile(setDisplayName(doc, 0, "Ada King"))).toBe(
      card.replace("item4.FN:Ada Lovelace", "item4.FN:Ada King"),
    );
  });

  it("keeps the group of an edited line, so its label still belongs to it", () => {
    const doc = parseVCardFile(GROUPED);
    const view = contactView(doc.cards[0]);
    expect(serializeVCardFile(setLineValue(doc, 0, view.phones[1].lineIndex, "+1 555 0111"))).toBe(
      GROUPED.replace("+1 555 0199", "+1 555 0111"),
    );
    expect(serializeVCardFile(setLineValue(doc, 0, view.emails[0].lineIndex, "ada@go.example"))).toBe(
      GROUPED.replace("Item2.email;type=INTERNET:ada@club.example", "Item2.EMAIL;type=INTERNET:ada@go.example"),
    );
  });

  it("removes the label together with its row, and no other line", () => {
    const doc = parseVCardFile(GROUPED);
    const view = contactView(doc.cards[0]);
    expect(serializeVCardFile(removeLine(doc, 0, view.phones[1].lineIndex))).toBe(
      GROUPED.replace("item1.TEL;type=pref:+1 555 0199\r\nitem1.X-ABLabel:Summer house\r\n", ""),
    );
    expect(serializeVCardFile(removeLine(doc, 0, view.phones[0].lineIndex))).toBe(
      GROUPED.replace("TEL;type=CELL;type=VOICE;type=pref:+1 555 0100\r\n", ""),
    );
  });

  it("keeps a label that still names another line of the group", () => {
    const shared = GROUPED.replace("item1.X-ABLabel", "item1.EMAIL:house@example.com\r\nitem1.X-ABLabel");
    const doc = parseVCardFile(shared);
    const row = contactView(doc.cards[0]).phones[1];
    expect(serializeVCardFile(removeLine(doc, 0, row.lineIndex))).toBe(
      shared.replace("item1.TEL;type=pref:+1 555 0199\r\n", ""),
    );
  });
});

/** What Android writes: 2.1, with text beyond ASCII as quoted-printable, broken off with "=". */
const ANDROID = [
  "BEGIN:VCARD",
  "VERSION:2.1",
  "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=C3=96=7A=74=C3=BC=72=6B;=C3=96=7A=67=C3=BC=72;;;",
  "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=C3=96=7A=67=C3=BC=72=20=C3=96=7A=",
  "=74=C3=BC=72=6B",
  "TEL;CELL:+90 532 123 45 67",
  "TEL;WORK;PREF:+90 212 123 45 67",
  "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=44=6F=C4=9F=75=6D=20=67=C3=BC=",
  "",
  "EMAIL;HOME:ozgur@example.com",
  "END:VCARD",
].join("\r\n") + "\r\n";

describe("quoted-printable lines", () => {
  it("shows the name as text and the type of each number", () => {
    const view = contactView(parseVCardFile(ANDROID).cards[0]);
    expect(view.displayName).toBe("Özgür Öztürk");
    expect(view.phones.map((p) => [p.label, p.value])).toEqual([
      ["cell", "+90 532 123 45 67"],
      ["work", "+90 212 123 45 67"],
    ]);
    expect(view.emails.map((e) => [e.label, e.value])).toEqual([["home", "ozgur@example.com"]]);
    expect(view.hiddenCount).toBe(1);
  });

  it("falls back to N, and reads bytes that are not UTF-8 one by one", () => {
    const noFn = ANDROID.replace(/FN;[^\r]*\r\n[^\r]*\r\n/, "");
    expect(contactView(parseVCardFile(noFn).cards[0]).displayName).toBe("Özgür Öztürk");
    const latin1 = "BEGIN:VCARD\r\nVERSION:2.1\r\nFN;QUOTED-PRINTABLE:J=FCrgen Gro=DF\r\nEND:VCARD\r\n";
    expect(contactView(parseVCardFile(latin1).cards[0]).displayName).toBe("Jürgen Groß");
  });

  it("changes one line when a number is edited, and keeps the empty line that ends the note", () => {
    const doc = parseVCardFile(ANDROID);
    expect(serializeVCardFile(doc)).toBe(ANDROID);
    const row = contactView(doc.cards[0]).phones[0];
    expect(serializeVCardFile(setLineValue(doc, 0, row.lineIndex, "+90 532 000 00 00"))).toBe(
      ANDROID.replace("+90 532 123 45 67", "+90 532 000 00 00"),
    );
  });

  it("writes a new name the same way and leaves nothing of the old one behind", () => {
    const name = "Özgür Şahin; 100% = tamam, ığüşöç ".repeat(3).trim();
    const doc = setDisplayName(parseVCardFile(ANDROID), 0, name);
    const out = serializeVCardFile(doc);
    expect(contactView(parseVCardFile(out).cards[0]).displayName).toBe(name);
    const before = ANDROID.split("\r\n");
    const after = out.split("\r\n");
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    expect(after.slice(-7)).toEqual(before.slice(-7));
    const written = after.slice(3, -7);
    expect(written[0]).toMatch(/^FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:/);
    // Every line but the last says that it goes on, and none has more than 76 plain characters.
    expect(written.every((l, i) => /^[\x20-\x7e]{1,76}$/.test(l) && l.endsWith("=") === i < written.length - 1)).toBe(true);
  });

  it("says that a new name is UTF-8 when the line said something else, or nothing", () => {
    for (const head of ["FN;ENCODING=QUOTED-PRINTABLE", "FN;CHARSET=ISO-8859-1;ENCODING=QUOTED-PRINTABLE"]) {
      const card = `BEGIN:VCARD\r\nVERSION:2.1\r\n${head}:J=FCrgen\r\nEND:VCARD\r\n`;
      const out = serializeVCardFile(setDisplayName(parseVCardFile(card), 0, "Jörg"));
      expect(out).toBe("BEGIN:VCARD\r\nVERSION:2.1\r\nFN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:J=C3=B6rg\r\nEND:VCARD\r\n");
    }
  });

  it("does not read past the end of a card whose last line was cut off", () => {
    const cut = "BEGIN:VCARD\r\nVERSION:2.1\r\nTEL;CELL:555-0100\r\nFN;ENCODING=QUOTED-PRINTABLE:Ada=\r\nEND:VCARD\r\n";
    const doc = parseVCardFile(cut + TWO_CARDS);
    expect(doc.cards.map((c) => contactView(c).displayName)).toEqual(["Ada", "Ada Lovelace", "Adam Smith"]);
    expect(serializeVCardFile(doc)).toBe(cut + TWO_CARDS);
    // Nor may a row added below it become part of it.
    const added = parseVCardFile(serializeVCardFile(addEmail(addPhone(doc, 0, "work", "555-0177"), 0, "home", "ada@example.com")));
    const view = contactView(added.cards[0]);
    expect(view.displayName).toBe("Ada");
    expect(view.phones.map((p) => p.value)).toEqual(["555-0100", "555-0177"]);
    expect(view.emails.map((e) => e.value)).toEqual(["ada@example.com"]);
  });
});

describe("empty lines inside a card", () => {
  it("stay, because one of them ends the photo in a 2.1 file", () => {
    const card = [
      "BEGIN:VCARD", "VERSION:2.1", "FN:Ada", "PHOTO;ENCODING=BASE64;JPEG:/9j/4AAQSkZJRgABAQ", " AQABAAD/2wBDAAgGBgcG", "",
      "X-VENDOR-FLAG:keep-me", "TEL;CELL:555-0100", "END:VCARD",
    ].join("\r\n") + "\r\n";
    const doc = parseVCardFile(card);
    const view = contactView(doc.cards[0]);
    expect(view.hiddenCount).toBe(2);
    expect(serializeVCardFile(setLineValue(doc, 0, view.phones[0].lineIndex, "555-0111"))).toBe(
      card.replace("555-0100", "555-0111"),
    );
  });
});

/** Files as programs and accidents leave them. A save may touch the edited line and nothing else. */
const APPLE = GROUPED.replace("END:VCARD", "NOTE:Folded where the phone folded it\\, not at seven\r\n ty five characters.\r\na line that is no property\r\nEND:VCARD");
const NO_END = [
  "BEGIN:VCARD", "VERSION:3.0", "FN:Anna First", "TEL;TYPE=CELL:111", "NOTE:keep me",
  "BEGIN:VCARD", "VERSION:3.0", "FN:Bora Second", "TEL;TYPE=CELL:222", "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0", "FN:Cem Third", "TEL:333", "END:VCARD", "",
].join("\r\n");
const AGENT = [
  "BEGIN:VCARD", "VERSION:2.1", "N:Friday;Fred", "FN:Fred Friday", "TEL;WORK:+1-213-555-1234", "AGENT:",
  "BEGIN:VCARD", "VERSION:2.1", "N:Moneypenny;Jane", "TEL;CELL:+1-919-555-1234", "END:VCARD",
  "EMAIL;INTERNET:fred@example.com", "END:VCARD",
  "BEGIN:VCARD", "VERSION:2.1", "FN:Next Person", "TEL:5", "END:VCARD", "",
].join("\r\n");
const QP = "CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE";

describe("a file is kept byte for byte", () => {
  const files: [string, string, string[]][] = [
    ["a contact without an END line", NO_END, ["Anna First", "Bora Second", "Cem Third"]],
    ["a contact that holds another one", AGENT, ["Fred Friday", "Jane Moneypenny", "Next Person"]],
    ["an iPhone export", APPLE, ["Ada Lovelace"]],
    ["an Android export", ANDROID, ["Özgür Öztürk"]],
    ["Unix line ends", APPLE.replace(/\r\n/g, "\n"), ["Ada Lovelace"]],
    ["old Mac line ends", APPLE.replace(/\r\n/g, "\r"), ["Ada Lovelace"]],
    ["both kinds of line ends", TWO_CARDS + TWO_CARDS.replace(/\r\n/g, "\n"), ["Ada Lovelace", "Adam Smith", "Ada Lovelace", "Adam Smith"]],
    ["no last line end", TWO_CARDS.trimEnd(), ["Ada Lovelace", "Adam Smith"]],
    ["the file cut off inside a contact", "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\nTEL:1", ["Ada"]],
    ["a byte order mark", `\uFEFF${APPLE}`, ["Ada Lovelace"]],
    ["text around and between the contacts", `exported\r\n\r\n${APPLE}\r\n; next\r\n${APPLE}\r\n\r\n`, ["Ada Lovelace", "Ada Lovelace"]],
    ["a BEGIN line with nothing below it", `BEGIN:VCARD\r\n\r\n${APPLE}BEGIN:VCARD\r\n`, ["Ada Lovelace"]],
    ["lower case markers and a trailing space", "begin:vcard \r\nversion:3.0\r\nfn:Ada\r\nend:vcard\r\n", ["Ada"]],
    ["a cut-off value above a folded END line", `BEGIN:VCARD\r\nVERSION:2.1\r\nFN:Ada\r\nNOTE;${QP}:abc=\r\nEND:VCARD\r\n \r\n`, ["Ada"]],
    ["no contact at all", "just text\r\n\r\n", []],
  ];

  it.each(files)("%s: every contact is listed", (_name, file, names) => {
    const doc = parseVCardFile(file);
    expect(doc.cards.map((c) => contactView(c).displayName)).toEqual(names);
    expect(serializeVCardFile(doc)).toBe(file);
  });

  it.each(files)("%s: a new name or number changes its own line", (_name, file) => {
    const doc = parseVCardFile(file);
    doc.cards.forEach((card, at) => {
      const view = contactView(card);
      const edits = view.phones.map((p) => p.lineIndex).concat(card.lines.findIndex((l) => l.name === "FN")).filter((i) => i >= 0);
      for (const lineIndex of edits) {
        const next = setLineValue(doc, at, lineIndex, "0999");
        const out = serializeVCardFile(next);
        const start = out.indexOf("0999");
        const line = card.lines[lineIndex].raw;
        const before = file.slice(0, file.length - out.slice(start + 4).length);
        expect(before.endsWith(line.replace(/[\r\n]+$/, ""))).toBe(true);
        expect(file.endsWith(out.slice(start + 4))).toBe(true);
        expect(contactView(parseVCardFile(out).cards[at])).toEqual(contactView(next.cards[at]));
      }
    });
  });

  it("a new row goes into its own contact, also when that one has no END line", () => {
    const anna = serializeVCardFile(addPhone(parseVCardFile(NO_END), 0, "home", "444"));
    expect(anna).toBe(NO_END.replace("NOTE:keep me\r\n", "NOTE:keep me\r\nTEL;TYPE=HOME:444\r\n"));
    // Whoever reads AGENT properly wants the other contact right below it.
    const fred = serializeVCardFile(addPhone(parseVCardFile(AGENT), 0, "home", "444"));
    expect(fred).toBe(AGENT.replace("AGENT:\r\n", "TEL;TYPE=HOME:444\r\nAGENT:\r\n"));
    // The last line of a file that was cut off has no line end of its own yet.
    const cut = parseVCardFile("BEGIN:VCARD\nVERSION:3.0\nFN:Ada");
    expect(serializeVCardFile(addEmail(addPhone(cut, 0, "home", "444"), 0, "work", "a@example.com")))
      .toBe("BEGIN:VCARD\nVERSION:3.0\nFN:Ada\nTEL;TYPE=HOME:444\nEMAIL;TYPE=WORK:a@example.com\n");
    const broken = parseVCardFile(`BEGIN:VCARD\r\nVERSION:2.1\r\nFN;${QP}:Ada=`);
    const view = contactView(parseVCardFile(serializeVCardFile(addPhone(broken, 0, "home", "444"))).cards[0]);
    expect([view.displayName, view.phones[0].value]).toEqual(["Ada", "444"]);
  });

  it("a new contact starts on a line of its own", () => {
    for (const file of [TWO_CARDS.trimEnd(), "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada", "just text", ""]) {
      const out = serializeVCardFile(addCard(parseVCardFile(file), "Grace Hopper"));
      expect(out.startsWith(file)).toBe(true);
      expect(out.slice(file.length)).toMatch(/^(\r?\n)?BEGIN:VCARD\r?\nVERSION:3.0\r?\nFN:Grace Hopper\r?\nEND:VCARD\r?\n$/);
      expect(contactView(parseVCardFile(out).cards.at(-1)!).displayName).toBe("Grace Hopper");
    }
  });

  it("a removed contact takes no text along that is not its own", () => {
    const doc = parseVCardFile(AGENT);
    expect(serializeVCardFile(removeCard(doc, 1))).toBe(
      AGENT.replace("BEGIN:VCARD\r\nVERSION:2.1\r\nN:Moneypenny;Jane\r\nTEL;CELL:+1-919-555-1234\r\nEND:VCARD\r\n", ""),
    );
    const noted = `exported\r\n${TWO_CARDS.replace("END:VCARD\r\n", "END:VCARD\r\n; next\r\n")}`;
    const adam = noted.slice(noted.indexOf("; next"));
    expect(serializeVCardFile(removeCard(parseVCardFile(noted), 0))).toBe(`exported\r\n${adam}`);
    expect(serializeVCardFile(removeCard(removeCard(parseVCardFile(noted), 0), 0))).toBe("exported\r\n; next\r\n");
  });

  it("a card with two names shows the one a rename writes", () => {
    const file = "BEGIN:VCARD\r\nVERSION:4.0\r\nFN;LANGUAGE=en:Ada\r\nFN;LANGUAGE=de:Adele\r\nEND:VCARD\r\n";
    const next = setDisplayName(parseVCardFile(file), 0, "Grace");
    expect(contactView(next.cards[0]).displayName).toBe("Grace");
    expect(serializeVCardFile(next)).toBe(file.replace("Ada", "Grace"));
  });

  it("a long run of stray CRs does not hold up the reader", () => {
    const file = `BEGIN:VCARD\nFN:Ada${"\r".repeat(200_000)}x\nEND:VCARD\n`;
    const start = Date.now();
    expect(serializeVCardFile(parseVCardFile(file))).toBe(file);
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it("a quoted parameter keeps its colons and semicolons", () => {
    const file = 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Ada\r\nTEL;X-LABEL="desk: left; by the door";TYPE=work:555\r\nEND:VCARD\r\n';
    const doc = parseVCardFile(file);
    const [phone] = contactView(doc.cards[0]).phones;
    expect([phone.label, phone.value]).toEqual(["work", "555"]);
    expect(serializeVCardFile(setLineValue(doc, 0, phone.lineIndex, "556"))).toBe(file.replace(":555", ":556"));
    // A quote that never closes is just a character.
    const stray = file.replace('X-LABEL="desk: left; by the door"', 'X-SIZE=6"');
    expect(contactView(parseVCardFile(stray).cards[0]).phones[0]).toMatchObject({ label: "work", value: "555" });
  });
});
