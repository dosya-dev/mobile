import { EMBEDDED_THUMB_SIZE, RAW_TILE_MAX_BYTES, gridThumbSize, thumbCandidates, thumbPlaceholder } from "./thumbSource";
import type { FileItem } from "./types";

jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "tok_live" }));
jest.mock("@/api", () => ({ API_BASE_URL: "https://api.test" }));

function file(over: Partial<FileItem> = {}): FileItem {
  return {
    id: "f1", name: "photo.jpg", size_bytes: 3_000_000, mime_type: "image/jpeg", extension: ".jpg",
    created_at: 1, updated_at: 1, current_version: 4, lock_mode: "none", share_count: 0, comment_count: 0,
    ...over,
  };
}

// The server answers from the camera's embedded EXIF preview ONLY at this
// width and only for image/jpeg. Ask for anything else and it 302s to /raw and
// ships the multi-megabyte original, which is what made a hundred-photo folder
// take minutes on mobile and seconds in a browser.
describe("the embedded-preview width", () => {
  it("is the width the server's fast path requires", () => {
    expect(EMBEDDED_THUMB_SIZE).toBe(128);
  });

  it("is what a JPEG list row asks for first", () => {
    const [first] = thumbCandidates(file(), "list");
    expect(first.uri).toContain("/thumb?");
    expect(first.uri).toContain("w=128");
  });

  // A grid tile is bigger, and the server decodes JPEG now - so it asks for a
  // real 512 derivative rather than upscaling the ~160px EXIF preview. The list
  // keeps 128, where the preview still answers with no decode at all.
  it("lets a JPEG grid tile ask for a real resize", () => {
    expect(thumbCandidates(file(), "grid")[0].uri).toContain("w=512");
    expect(thumbCandidates(file(), "list")[0].uri).toContain("w=128");
  });
});

describe("thumbCandidates", () => {
  it("falls back to the original for a JPEG with no embedded preview", () => {
    const c = thumbCandidates(file(), "list");
    expect(c).toHaveLength(2);
    expect(c[1].uri).toContain("/raw");
  });

  it("matches a JPEG by extension when the mime is unhelpful", () => {
    const c = thumbCandidates(file({ mime_type: "application/octet-stream", extension: ".JPEG" }), "list");
    expect(c[0].uri).toContain("w=128");
  });

  // HEIC is the one format the server really decodes, and Android cannot
  // render the original at all - so there is nothing to fall back TO.
  it("asks only the server for HEIC, and sizes it to the surface", () => {
    const heic = file({ mime_type: "image/heic", extension: ".heic" });
    const list = thumbCandidates(heic, "list");
    const grid = thumbCandidates(heic, "grid");
    expect(list).toHaveLength(1);
    expect(list[0].uri).toContain("w=128");
    expect(grid[0].uri).toContain("w=512");
  });

  // The server generates a real WebP derivative for PNG now, so it gets the
  // cheap path too - and unlike JPEG's fixed-size EXIF preview, a bigger
  // request is a bigger resize rather than a fall off the fast path.
  it("asks the server to resize a PNG, sized to the surface", () => {
    const png = file({ mime_type: "image/png", extension: ".png" });
    expect(thumbCandidates(png, "list")[0].uri).toContain("w=128");
    expect(thumbCandidates(png, "grid")[0].uri).toContain("w=512");
    // Still falls back: an oversize PNG is refused by the pixel budget.
    expect(thumbCandidates(png, "list")[1].uri).toContain("/raw");
  });

  // No derivative path exists for these server-side, so /thumb would buy only
  // a redirect that drops the auth header.
  it("goes straight to the original for formats with no fast path", () => {
    for (const [mime, ext] of [["image/webp", ".webp"], ["image/gif", ".gif"]]) {
      const c = thumbCandidates(file({ mime_type: mime, extension: ext }), "list");
      expect(c).toHaveLength(1);
      expect(c[0].uri).toContain("/raw");
    }
  });

  it("carries the bearer on every candidate - both routes are authenticated", () => {
    for (const c of thumbCandidates(file(), "list")) {
      expect(c.headers).toEqual({ Authorization: "Bearer tok_live" });
    }
  });

  it("pins the version, so a new upload is never served from the old cache entry", () => {
    for (const c of thumbCandidates(file({ current_version: 9 }), "list")) {
      expect(c.uri).toContain("version=9");
    }
  });

  it("is stable across calls, so the disk cache can actually hit", () => {
    expect(thumbCandidates(file(), "list")[0].uri).toBe(thumbCandidates(file(), "list")[0].uri);
  });
});

// A grid tile's 512 is a full server decode (seconds per photo on a cold
// cache); the placeholder is the camera preview that needs none.
describe("thumbPlaceholder", () => {
  it("gives a JPEG grid tile the embedded preview, marked embedded-only, with auth", () => {
    const p = thumbPlaceholder(file(), "grid");
    expect(p?.uri).toBe("https://api.test/api/files/f1/thumb?version=4&w=128&embedded=only");
    expect(p?.headers).toEqual({ Authorization: "Bearer tok_live" });
  });

  it("gives none to a list row, which already loads the preview itself", () => {
    expect(thumbPlaceholder(file(), "list")).toBeNull();
  });

  it("gives none to formats without an embedded preview", () => {
    expect(thumbPlaceholder(file({ mime_type: "image/png", extension: ".png" }), "grid")).toBeNull();
  });

  it("gives a HEIC tile that needs 512 its thmb item at 256, embedded-only", () => {
    const heic = file({ mime_type: "image/heic", extension: ".heic" });
    expect(thumbPlaceholder(heic, "grid", 480)?.uri).toBe("https://api.test/api/files/f1/thumb?version=4&w=256&embedded=only");
  });

  it("gives a HEIC tile that only needs 256 no placeholder - the real request is already the cheap one", () => {
    expect(thumbPlaceholder(file({ mime_type: "image/heic", extension: ".heic" }), "grid", 240)).toBeNull();
  });
});

// A 720px phone's 3-up tile is 240px. 512 there wasted bytes, and for HEIC it
// forced a decode of every tile of the full frame instead of the thmb item.
describe("grid thumbnail size", () => {
  it("asks for 256 when the tile is at most 256 physical pixels", () => {
    expect(gridThumbSize(240)).toBe(256);
    expect(gridThumbSize(256)).toBe(256);
  });

  it("asks for 512 for larger tiles, or when the size is unknown", () => {
    expect(gridThumbSize(257)).toBe(512);
    expect(gridThumbSize(undefined)).toBe(512);
  });

  it("is what a grid tile requests", () => {
    expect(thumbCandidates(file(), "grid", 240)[0].uri).toContain("w=256");
    expect(thumbCandidates(file({ mime_type: "image/heic", extension: ".heic" }), "grid", 240)[0].uri).toContain("w=256");
    expect(thumbCandidates(file(), "grid", 480)[0].uri).toContain("w=512");
  });
});

// A tile must never pull a very large original just to stand in for a
// thumbnail: sixteen of those in flight is what fills the heap.
describe("the original as a tile's fallback", () => {
  const big = RAW_TILE_MAX_BYTES + 1;

  it("is dropped for a large JPEG or PNG, which keeps its thumbnail request", () => {
    for (const over of [{}, { mime_type: "image/png", extension: ".png" }]) {
      const c = thumbCandidates(file({ ...over, size_bytes: big }), "grid", 240);
      expect(c).toHaveLength(1);
      expect(c[0].uri).toContain("/thumb");
    }
  });

  it("leaves a large WebP or GIF with nothing to load, so the tile shows its icon", () => {
    expect(thumbCandidates(file({ mime_type: "image/webp", extension: ".webp", size_bytes: big }), "list")).toEqual([]);
    expect(thumbCandidates(file({ mime_type: "image/gif", extension: ".gif", size_bytes: big }), "grid", 240)).toEqual([]);
  });

  it("is kept at the limit and when the size is not known", () => {
    expect(thumbCandidates(file({ mime_type: "image/webp", extension: ".webp", size_bytes: RAW_TILE_MAX_BYTES }), "list")).toHaveLength(1);
    const { size_bytes: _size, ...unsized } = file({ mime_type: "image/gif", extension: ".gif" });
    expect(thumbCandidates(unsized, "list")).toHaveLength(1);
  });
});
