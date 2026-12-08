jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///var/mobile/Containers/Data/Application/ABC/Documents/",
  cacheDirectory: "file:///var/mobile/Containers/Data/Application/ABC/Library/Caches/",
}));

import { isAllowedShareSource, normalizeFilePath } from "./sourceGuard";

/**
 * Bounty ct_ABHg: toUploadDrafts() copies with dosya.dev's own permissions, so a
 * URI naming our own sandbox or provider turned the share sheet into a way for
 * any app to make us read our private files. These pin the JS-side refusal that
 * backs up the native receiver.
 */
describe("isAllowedShareSource - Android", () => {
  it("accepts content:// from another app's provider", () => {
    expect(isAllowedShareSource("content://com.android.providers.downloads.documents/document/42", "android")).toBe(true);
    expect(isAllowedShareSource("content://com.google.android.apps.photos.contentprovider/0/1/x", "android")).toBe(true);
  });

  it("refuses every file:// URI, including the reported offline.db path", () => {
    expect(isAllowedShareSource("file:///data/user/0/dev.dosya/files/offline/acc/offline.db", "android")).toBe(false);
    expect(isAllowedShareSource("file:///data/data/dev.dosya/databases/x.db", "android")).toBe(false);
    expect(isAllowedShareSource("file:///sdcard/Download/../../data/user/0/dev.dosya/files/a", "android")).toBe(false);
    expect(isAllowedShareSource("file:///sdcard/Download/a.pdf", "android")).toBe(false);
  });

  it("refuses content:// into our own providers, however the authority is dressed up", () => {
    for (const uri of [
      "content://dev.dosya.documents/document/root",
      "content://dev.dosya.FileSystemFileProvider/cached/offline.db",
      "content://dev.dosya/x",
      "content://0@dev.dosya.documents/document/1",
      "content://DEV.DOSYA.documents/document/1",
    ]) {
      expect(isAllowedShareSource(uri, "android")).toBe(false);
    }
  });

  it("does not mistake a lookalike authority for ours", () => {
    expect(isAllowedShareSource("content://dev.dosyaevil.provider/x", "android")).toBe(true);
  });

  it("refuses content:// without an authority and any other scheme", () => {
    expect(isAllowedShareSource("content:///x", "android")).toBe(false);
    expect(isAllowedShareSource("https://example.com/a.pdf", "android")).toBe(false);
    expect(isAllowedShareSource("/data/user/0/dev.dosya/files/a", "android")).toBe(false);
  });
});

describe("isAllowedShareSource - iOS", () => {
  const C = "file:///var/mobile/Containers/Data/Application/ABC";

  it("accepts the Inbox copy iOS makes of an opened document, with or without /private", () => {
    expect(isAllowedShareSource(`${C}/Documents/Inbox/invoice.pdf`, "ios")).toBe(true);
    expect(isAllowedShareSource("file:///private/var/mobile/Containers/Data/Application/ABC/Documents/Inbox/a.pdf", "ios")).toBe(true);
    expect(isAllowedShareSource(`${C}/tmp/dev.dosya.app-Inbox/a.pdf`, "ios")).toBe(true);
  });

  it("refuses anything else inside our container", () => {
    expect(isAllowedShareSource(`${C}/Documents/offline/acc/offline.db`, "ios")).toBe(false);
    expect(isAllowedShareSource(`${C}/Library/Caches/upload-1.pdf`, "ios")).toBe(false);
    expect(isAllowedShareSource(`${C}/Library/Application%20Support/x.db`, "ios")).toBe(false);
    expect(isAllowedShareSource(`${C}/tmp/other/a.pdf`, "ios")).toBe(false);
  });

  it("is not fooled by .. or percent-encoded traversal out of the Inbox", () => {
    expect(isAllowedShareSource(`${C}/Documents/Inbox/../offline/acc/offline.db`, "ios")).toBe(false);
    expect(isAllowedShareSource(`${C}/Documents/Inbox/%2E%2E/offline/offline.db`, "ios")).toBe(false);
    expect(isAllowedShareSource(`${C}/Documents/Inbox%2F..%2Foffline.db`, "ios")).toBe(false);
    expect(isAllowedShareSource(`${C}/Documents/Inbox/%ZZ.pdf`, "ios")).toBe(false);
  });

  it("allows file:// outside our container (not ours to protect)", () => {
    expect(isAllowedShareSource("file:///var/mobile/Containers/Shared/AppGroup/X/a.pdf", "ios")).toBe(true);
  });
});

describe("normalizeFilePath", () => {
  it("resolves dot segments, duplicate slashes and the /private alias", () => {
    expect(normalizeFilePath("file:///a//b/./c/../d.txt")).toBe("/a/b/d.txt");
    expect(normalizeFilePath("file:///private/var/x/")).toBe("/var/x/");
    expect(normalizeFilePath("file:///../../etc/passwd")).toBe("/etc/passwd");
  });

  it("returns null for non-file or undecodable input", () => {
    expect(normalizeFilePath("content://x/y")).toBeNull();
    expect(normalizeFilePath("file:///a/%E0%A4%A")).toBeNull();
    expect(normalizeFilePath("file:///a/%00b")).toBeNull();
  });
});
