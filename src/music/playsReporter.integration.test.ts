import TrackPlayer, { Event } from "react-native-track-player";
import { startPlaysReporter } from "./playsReporter";
import { recordPlay } from "./api";
import { playMusicQueue } from "@/player/controller";
import { resolveTrackUrl } from "@/player/resolver";
import { usePlayerStore } from "@/player/playerStore";
import { useWorkspaceStore } from "@/files/workspaceStore";
import type { PlayerTrack } from "@/player/types";

// Real controller + reporter: only the edges are mocked.
jest.mock("react-native-track-player");
jest.mock("./api", () => ({ recordPlay: jest.fn(async () => {}) }));
jest.mock("@/player/resolver", () => ({ resolveTrackUrl: jest.fn() }));
jest.mock("@/player/cache", () => ({ cacheTrack: jest.fn(async () => {}), cancelCachingExcept: jest.fn(), getCachedUri: jest.fn(async () => null), markPlayed: jest.fn(async () => {}) }));
jest.mock("@/player/metadata/extract", () => ({ extractMetadataFromUrl: jest.fn(async () => ({})) }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));
const { __emit, __reset } = jest.requireMock("react-native-track-player");

const song = (fileId: string): PlayerTrack => ({ fileId, title: fileId, artist: "A", extension: "mp3", sizeBytes: 1, modifiedAt: 0, source: "music", listId: "l1" });
const flush = () => new Promise((r) => setImmediate(r));

it("a workspace switch while playMusicQueue is still pending ends cleared, with no play for the old workspace", async () => {
  __reset();
  usePlayerStore.getState().clear();
  useWorkspaceStore.setState({ activeId: "ws1" });
  const stop = startPlaysReporter(() => useWorkspaceStore.getState().activeId);
  let release!: (v: { url: string; fromCache: boolean }) => void;
  (resolveTrackUrl as jest.Mock).mockImplementationOnce(() => new Promise((r) => { release = r; }));
  // Pretend the native player announces the start as soon as it is skipped to.
  (TrackPlayer.skip as jest.Mock).mockImplementationOnce(async (i: number) => { __emit(Event.PlaybackActiveTrackChanged, { index: i }); });

  const starting = playMusicQueue([song("f1"), song("f2")], "f1", "Playlist");
  await flush();
  useWorkspaceStore.setState({ activeId: "ws2" });
  release({ url: "https://r2/f1", fromCache: false });
  await starting;
  await flush();
  await flush();

  expect(usePlayerStore.getState().queue).toEqual([]);
  __emit(Event.PlaybackProgressUpdated, { position: 31, duration: 300, buffered: 0, track: 0 });
  expect(recordPlay).not.toHaveBeenCalled();
  stop();
});
