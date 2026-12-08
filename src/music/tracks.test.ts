import { Platform } from "react-native";
import { isPlayableTrack, librarySongToTrack, musicItemToTrack } from "./tracks";
import type { LibrarySong, MusicItem } from "./api";

const item = (over: Partial<MusicItem> = {}): MusicItem => ({
  file_id: "f1", position: 0, added_by: "u1", added_at: 100, name: "Demo 7 (rough mix).mp3",
  size_bytes: 1234, extension: "mp3", meta: { title: "", artist: "Band", album: "First", duration_ms: 61000 },
  ...over,
});

const originalOS = Platform.OS;
afterEach(() => { Object.defineProperty(Platform, "OS", { value: originalOS, configurable: true }); });

describe("musicItemToTrack", () => {
  it("maps tag title/artist with file-name fallback", () => {
    const t = musicItemToTrack(item(), "l1");
    expect(t.title).toBe("Demo 7 (rough mix)");
    expect(t.artist).toBe("Band");
    expect(t).toMatchObject({ fileId: "f1", extension: "mp3", sizeBytes: 1234, source: "music", listId: "l1", album: "First", durationMs: 61000 });
    expect(musicItemToTrack(item({ meta: { title: "Real Title", artist: null } }), null)).toMatchObject({ title: "Real Title", artist: "", listId: null });
    expect(musicItemToTrack(item({ meta: null }), null).title).toBe("Demo 7 (rough mix)");
  });

  it("skips unplayable on iOS", () => {
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    expect(isPlayableTrack(musicItemToTrack(item({ name: "a.opus", extension: "opus" }), null))).toBe(false);
    expect(isPlayableTrack(musicItemToTrack(item(), null))).toBe(true);
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    expect(isPlayableTrack(musicItemToTrack(item({ name: "a.opus", extension: "opus" }), null))).toBe(true);
  });
});

describe("librarySongToTrack", () => {
  it("maps a library song with no list", () => {
    const song: LibrarySong = { file_id: "s1", name: "Intro.flac", folder_id: null, extension: "flac", size_bytes: 9, created_at: 7, artist: "X", album: "Y", duration_ms: 1000 };
    expect(librarySongToTrack(song)).toMatchObject({ fileId: "s1", title: "Intro", artist: "X", album: "Y", durationMs: 1000, source: "music", listId: null, sizeBytes: 9 });
  });
});

describe("cache key stability", () => {
  it("gives the same modifiedAt for one file from two playlists and from the library", () => {
    const meta = { title: "T", artist: "A", read_at: 555 };
    const a = musicItemToTrack(item({ added_at: 100, position: 0, meta }), "l1");
    const b = musicItemToTrack(item({ added_at: 999, position: 7, meta }), "l2");
    const c = librarySongToTrack({ file_id: "f1", name: "Demo 7 (rough mix).mp3", folder_id: null, extension: "mp3", size_bytes: 1234, created_at: 42, ...meta });
    expect(a.modifiedAt).toBe(555);
    expect(b.modifiedAt).toBe(a.modifiedAt);
    expect(c.modifiedAt).toBe(a.modifiedAt);
    expect(c.sizeBytes).toBe(a.sizeBytes);
  });

  it("never uses the per-list added_at when no tag row exists", () => {
    expect(musicItemToTrack(item({ added_at: 100, meta: null }), "l1").modifiedAt).toBe(0);
    expect(musicItemToTrack(item({ added_at: 999, meta: null }), "l2").modifiedAt).toBe(0);
  });
});
