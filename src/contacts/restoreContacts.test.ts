import { serializeVCards } from "./vcard";

const mockVcf = serializeVCards([
  { name: "Ada", firstName: "Ada", lastName: "L", phones: [{ label: "mobile", number: "1" }], emails: [] },
  { name: "Bob", phones: [], emails: [{ label: "home", address: "b@x.com" }] },
]);

jest.mock("expo-file-system/legacy", () => ({
  readAsStringAsync: jest.fn(async () => mockVcf),
  getInfoAsync: jest.fn(async () => ({ exists: true, isDirectory: false, size: mockVcf.length })),
}));
jest.mock("./contactsSource", () => ({
  addContact: jest.fn(),
  requestContactsPermission: jest.fn(async () => true),
}));

import * as FileSystem from "expo-file-system/legacy";
import { addContact, requestContactsPermission } from "./contactsSource";
import { MAX_RESTORE_CONTACTS, restoreContacts } from "./restoreContacts";
import { MAX_VCF_PARSE_BYTES } from "./vcardFile";

const addContactMock = addContact as jest.Mock;
beforeEach(() => jest.clearAllMocks());

describe("restoreContacts", () => {
  it("adds every parsed contact and returns the count", async () => {
    addContactMock.mockResolvedValue("id");
    const res = await restoreContacts("file:///cache/contacts.vcf");
    expect(addContactMock).toHaveBeenCalledTimes(2);
    expect(addContactMock.mock.calls[0][0]).toMatchObject({ name: "Ada" });
    expect(res).toEqual({ added: 2, failed: 0 });
  });

  it("counts failures without aborting the batch", async () => {
    addContactMock.mockResolvedValueOnce("id").mockRejectedValueOnce(new Error("nope"));
    const res = await restoreContacts("file:///cache/contacts.vcf");
    expect(res).toEqual({ added: 1, failed: 1 });
  });

  it("throws when contacts permission is denied", async () => {
    (requestContactsPermission as jest.Mock).mockResolvedValueOnce(false);
    await expect(restoreContacts("file:///cache/contacts.vcf")).rejects.toThrow(/permission/i);
    expect(addContact).not.toHaveBeenCalled();
  });

  // Strix F24 (CWE-789): a 24 MB shared .vcf was read and parsed whole (394 MB of heap).
  describe("size limits", () => {
    const readMock = FileSystem.readAsStringAsync as jest.Mock;
    const infoMock = FileSystem.getInfoAsync as jest.Mock;
    const card = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:a\r\nTEL;TYPE=CELL:555\r\nEND:VCARD\r\n";

    it("refuses a file whose on-disk size is over the cap without reading it", async () => {
      infoMock.mockResolvedValueOnce({ exists: true, isDirectory: false, size: 24 * 1024 * 1024 });
      await expect(restoreContacts("file:///cache/big.vcf")).rejects.toThrow(/too large/i);
      expect(readMock).not.toHaveBeenCalled();
      expect(addContact).not.toHaveBeenCalled();
    });

    it("refuses a body over the cap when the size was not known up front", async () => {
      infoMock.mockResolvedValueOnce({ exists: false, isDirectory: false });
      readMock.mockResolvedValueOnce(card.repeat(Math.ceil((MAX_VCF_PARSE_BYTES + 1) / card.length)));
      const t0 = Date.now();
      await expect(restoreContacts("file:///cache/big.vcf")).rejects.toThrow(/too large/i);
      expect(Date.now() - t0).toBeLessThan(200);
      expect(addContact).not.toHaveBeenCalled();
    });

    it("refuses more cards than one restore adds, before parsing", async () => {
      const tiny = "BEGIN:VCARD\nEND:VCARD\n";
      const body = tiny.repeat(MAX_RESTORE_CONTACTS + 1);
      expect(body.length).toBeLessThan(MAX_VCF_PARSE_BYTES);
      infoMock.mockResolvedValueOnce({ exists: true, isDirectory: false, size: body.length });
      readMock.mockResolvedValueOnce(body);
      await expect(restoreContacts("file:///cache/many.vcf")).rejects.toThrow(/too large/i);
      expect(addContact).not.toHaveBeenCalled();
    });

    it("still restores an ordinary backup", async () => {
      addContactMock.mockResolvedValue("id");
      const body = card.repeat(50);
      infoMock.mockResolvedValueOnce({ exists: true, isDirectory: false, size: body.length });
      readMock.mockResolvedValueOnce(body);
      await expect(restoreContacts("file:///cache/ok.vcf")).resolves.toEqual({ added: 50, failed: 0 });
    });
  });
});
