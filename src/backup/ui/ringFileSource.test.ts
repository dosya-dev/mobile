jest.mock("expo-media-library", () => ({
  MediaType: { photo: "photo", video: "video" },
  SortBy: { creationTime: "creationTime" },
  getAssetsAsync: jest.fn(async () => ({ assets: [] })),
}));

import { liveBackupItems, ringFileKind, ringFilesMode, RING_FILES_MAX } from "./ringFileSource";
import type { UploadItem } from "@/upload/types";

const item = (id: string, status: UploadItem["status"], mime = "image/jpeg"): UploadItem =>
  ({ id, name: `${id}.jpg`, uri: `file://${id}`, size: 1, mime, folderId: null, workspaceId: "w1", status, progress: 0 });

describe("ringFilesMode", () => {
  it("is none whenever nothing is running", () => {
    expect(ringFilesMode("scanning", false)).toBe("none");
    expect(ringFilesMode("protected", false)).toBe("none");
  });
  it("separates looking, waiting and moving files", () => {
    expect(ringFilesMode("scanning", true)).toBe("checking");
    expect(ringFilesMode("holding", true)).toBe("waiting");
    expect(ringFilesMode("cooling", true)).toBe("waiting");
    expect(ringFilesMode("backing-up", true)).toBe("uploading");
  });
});

describe("ringFileKind", () => {
  it("reads the kind from the type, and a PDF from its name when the type is vague", () => {
    expect(ringFileKind("image/heic")).toBe("photo");
    expect(ringFileKind("video/quicktime")).toBe("video");
    expect(ringFileKind("application/pdf")).toBe("pdf");
    expect(ringFileKind("application/octet-stream", "Invoice.PDF")).toBe("pdf");
    expect(ringFileKind("application/msword", "a.doc")).toBe("doc");
    expect(ringFileKind(null)).toBe("doc");
  });
});

describe("liveBackupItems", () => {
  it("keeps only backup items that are moving or queued, in order, up to the cap", () => {
    const items = [
      item("manual_1", "uploading"),
      item("bk_done", "done"),
      item("bk_err", "error"),
      ...Array.from({ length: RING_FILES_MAX + 3 }, (_, i) => item(`bk_${i}`, i % 2 ? "queued" : "uploading")),
    ];
    const live = liveBackupItems(items);
    expect(live).toHaveLength(RING_FILES_MAX);
    expect(live[0].id).toBe("bk_0");
    expect(live.every((i) => i.id.startsWith("bk_") && (i.status === "uploading" || i.status === "queued"))).toBe(true);
  });
});

describe("ringFilesMode for a stopped run", () => {
  it("keeps the files in view, parked, although nothing is running", () => {
    expect(ringFilesMode("stopped", false)).toBe("waiting");
  });
});

describe("ringFilesMode while resuming", () => {
  it("moves like a check: it is looking for what is left", () => {
    expect(ringFilesMode("resuming", true)).toBe("checking");
  });
});
