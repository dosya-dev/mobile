import { parseVCards } from "./vcard";

const file = (...lines: string[]) => lines.join("\r\n") + "\r\n";

// Backups are not only our own: people upload what another phone exported.
describe("contact files other phones and services write", () => {
  it("keeps every number and address of an iPhone or iCloud export", () => {
    const [c] = parseVCards(file(
      "BEGIN:VCARD", "VERSION:3.0", "PRODID:-//Apple Inc.//iPhone OS 18.1//EN",
      "N:Lovelace;Ada;King;Dr.;", "FN:Dr. Ada King Lovelace",
      "EMAIL;type=INTERNET;type=HOME;type=pref:ada@example.com",
      "item1.EMAIL;type=INTERNET:ada@club.example",
      "item1.X-ABLabel:Chess club",
      "TEL;type=CELL;type=VOICE;type=pref:+44 20 5550 0100",
      "item2.TEL:+44 20 5550 0199",
      "item2.X-ABLabel:_$!<Assistant>!$_",
      "item3.ADR;type=HOME:;;1 Road;Town;;;", "item3.X-ABADR:gb",
      "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAAAQABAAD", " TEL:continued",
      "END:VCARD",
    ));
    expect(c).toEqual({
      name: "Dr. Ada King Lovelace", firstName: "Ada", middleName: "King", lastName: "Lovelace",
      phones: [{ label: "cell", number: "+44 20 5550 0100" }, { label: "Assistant", number: "+44 20 5550 0199" }],
      emails: [{ label: "home", address: "ada@example.com" }, { label: "Chess club", address: "ada@club.example" }],
    });
  });

  it("keeps the custom labels of a Google export", () => {
    const [c] = parseVCards(file(
      "BEGIN:VCARD", "VERSION:3.0", "FN:Grace Hopper", "N:Hopper;Grace;;;",
      "item1.EMAIL;TYPE=INTERNET:grace@example.com", "item1.X-ABLabel:",
      "TEL;TYPE=CELL:(555) 010-0001", "TEL;TYPE=WORK:(555) 010-0002",
      "CATEGORIES:myContacts", "END:VCARD",
    ));
    expect(c.phones).toEqual([{ label: "cell", number: "(555) 010-0001" }, { label: "work", number: "(555) 010-0002" }]);
    expect(c.emails).toEqual([{ label: "internet", address: "grace@example.com" }]);
  });

  it("reads the encoded names of an Android or Samsung export", () => {
    const [a, b] = parseVCards(file(
      "BEGIN:VCARD", "VERSION:2.1",
      "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=C3=96zt=C3=BCrk;=C5=9E=C3=BCkr=C3=BC;;;",
      "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=C5=9E=C3=BCkr=C3=BC=20=", "=C3=96zt=C3=BCrk",
      "TEL;CELL;PREF:+905550100", "TEL;HOME;VOICE:+902120100",
      "EMAIL;HOME:sukru@example.com", "END:VCARD",
      "BEGIN:VCARD", "VERSION:2.1", "N:;Plain;;;", "FN:Plain", "TEL;X-Kids:5550102", "END:VCARD",
    ));
    expect(a).toEqual({
      name: "Şükrü Öztürk", firstName: "Şükrü", lastName: "Öztürk",
      phones: [{ label: "cell", number: "+905550100" }, { label: "home", number: "+902120100" }],
      emails: [{ label: "home", address: "sukru@example.com" }],
    });
    expect(b.phones).toEqual([{ label: "x-kids", number: "5550102" }]);
  });

  it("reads a number written as a link, the way version 4.0 allows", () => {
    const [c] = parseVCards(file(
      "BEGIN:VCARD", "VERSION:4.0", "FN:Four",
      'TEL;VALUE=uri;TYPE="voice,home":tel:+1-555-010-0003', "END:VCARD",
    ));
    expect(c.phones).toEqual([{ label: "home", number: "+1-555-010-0003" }]);
  });

  it("leaves out lines that hold nothing", () => {
    const [c] = parseVCards(file("BEGIN:VCARD", "FN:Empty", "TEL;TYPE=CELL:", "EMAIL:", "END:VCARD"));
    expect(c).toMatchObject({ phones: [], emails: [] });
  });

  it("ends a part of the name after a backslash that is text", () => {
    const [c] = parseVCards(file("BEGIN:VCARD", "N:Back\\\\;Slash;;;", "END:VCARD"));
    expect(c).toMatchObject({ lastName: "Back\\", firstName: "Slash" });
  });

  it("keeps a contact whose last line is missing, and separators inside a name", () => {
    const out = parseVCards(file("BEGIN:VCARD", "N:Smith\\; Jones;Al;;;", "TEL:1", "BEGIN:VCARD", "FN:Next", "TEL:2", "END:VCARD"));
    expect(out).toEqual([
      { name: "Al Smith; Jones", firstName: "Al", lastName: "Smith; Jones", phones: [{ label: "other", number: "1" }], emails: [] },
      { name: "Next", phones: [{ label: "other", number: "2" }], emails: [] },
    ]);
  });
});
