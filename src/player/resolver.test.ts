import { AUDIO_URL_TTL_SECONDS, resolveTrackUrl } from "./resolver";
import { getCachedUri } from "./cache";
import { getDownloadUrl } from "@/files/api";
import { savedCopy } from "@/offline/read";
import type { PlayerTrack } from "./types";

jest.mock("./cache", () => ({ getCachedUri: jest.fn() }));
jest.mock("@/files/api", () => ({ getDownloadUrl: jest.fn() }));
jest.mock("@/offline/read", () => ({ savedCopy: jest.fn(async () => null) }));

const t: PlayerTrack = { fileId: "a1", title: "one", artist: "Mix", extension: "mp3", sizeBytes: 1000, modifiedAt: 5 };

afterEach(() => {
  jest.clearAllMocks();
  (savedCopy as jest.Mock).mockResolvedValue(null);
});

describe("resolveTrackUrl", () => {
  it("prefers the cache and never presigns for a hit", async () => {
    (getCachedUri as jest.Mock).mockResolvedValue("file:///cache/audio-cache/a1.mp3");
    expect(await resolveTrackUrl(t)).toEqual({ url: "file:///cache/audio-cache/a1.mp3", fromCache: true });
    expect(getDownloadUrl).not.toHaveBeenCalled();
  });

  it("presigns with the hour-long audio ttl on a miss", async () => {
    (getCachedUri as jest.Mock).mockResolvedValue(null);
    (getDownloadUrl as jest.Mock).mockResolvedValue("https://r2/a1");
    expect(await resolveTrackUrl(t)).toEqual({ url: "https://r2/a1", fromCache: false });
    expect(getDownloadUrl).toHaveBeenCalledWith("a1", undefined, AUDIO_URL_TTL_SECONDS);
    expect(AUDIO_URL_TTL_SECONDS).toBe(3600);
  });

  it("propagates presign failure (offline, uncached) to the caller", async () => {
    (getCachedUri as jest.Mock).mockResolvedValue(null);
    (getDownloadUrl as jest.Mock).mockRejectedValue(new Error("Network request failed"));
    await expect(resolveTrackUrl(t)).rejects.toThrow("Network request failed");
  });

  it("saved copy wins over cache and presigned URL", async () => {
    (savedCopy as jest.Mock).mockResolvedValue({ uri: "file:///offline/f1-v3.mp3", version: 3, rendition: "none" });
    (getCachedUri as jest.Mock).mockResolvedValue("file:///cache/audio-cache/f1.mp3");
    const r = await resolveTrackUrl({ ...t, fileId: "f1", version: 3 });
    expect(r.url).toBe("file:///offline/f1-v3.mp3");
    expect(savedCopy).toHaveBeenCalledWith("f1");
    expect(getDownloadUrl).not.toHaveBeenCalled();
    expect(getCachedUri).not.toHaveBeenCalled();
  });

  it("uses a saved copy when the track carries no version", async () => {
    (savedCopy as jest.Mock).mockResolvedValue({ uri: "file:///offline/a1-v1.mp3", version: 1, rendition: "none" });
    expect((await resolveTrackUrl(t)).url).toBe("file:///offline/a1-v1.mp3");
    expect(getDownloadUrl).not.toHaveBeenCalled();
  });

  it("skips an older saved copy while the newer version can be fetched", async () => {
    (savedCopy as jest.Mock).mockResolvedValue({ uri: "file:///offline/a1-v2.mp3", version: 2, rendition: "none" });
    (getCachedUri as jest.Mock).mockResolvedValue(null);
    (getDownloadUrl as jest.Mock).mockResolvedValue("https://r2/a1");
    expect(await resolveTrackUrl({ ...t, version: 3 })).toEqual({ url: "https://r2/a1", fromCache: false });
  });

  it("falls back to the older saved copy when the newer one cannot be fetched", async () => {
    (savedCopy as jest.Mock).mockResolvedValue({ uri: "file:///offline/a1-v2.mp3", version: 2, rendition: "none" });
    (getCachedUri as jest.Mock).mockResolvedValue(null);
    (getDownloadUrl as jest.Mock).mockRejectedValue(new Error("Network request failed"));
    expect((await resolveTrackUrl({ ...t, version: 3 })).url).toBe("file:///offline/a1-v2.mp3");
  });
});
