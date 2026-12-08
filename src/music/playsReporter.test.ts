import { Event } from "react-native-track-player";
import { startPlaysReporter } from "./playsReporter";
import { recordPlay } from "./api";
import { ApiError } from "@/api/errors";
import { clearMusicQueue } from "@/player/controller";
import { usePlayerStore } from "@/player/playerStore";
import { useWorkspaceStore } from "@/files/workspaceStore";
import type { PlayerTrack } from "@/player/types";

jest.mock("react-native-track-player");
// __emit/__reset exist only on the manual mock, not in the package types.
const { __emit, __reset } = jest.requireMock("react-native-track-player");
jest.mock("./api", () => ({ ...jest.requireActual("./api"), recordPlay: jest.fn(async () => {}) }));
jest.mock("@/player/controller", () => ({ clearMusicQueue: jest.fn(async () => {}) }));
jest.mock("@/lib/keychain", () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), deleteItem: jest.fn(async () => {}) }));

const track = (fileId: string, music = true): PlayerTrack => ({
  fileId, title: fileId, artist: "A", extension: "mp3", sizeBytes: 1, modifiedAt: 1,
  ...(music ? { source: "music" as const, listId: "l1" } : {}),
});

let stop: () => void;
const progress = (position: number) => __emit(Event.PlaybackProgressUpdated, { position, duration: 300, buffered: 0, track: 0 });
const changeTo = (index: number) => {
  usePlayerStore.getState().setIndex(index);
  __emit(Event.PlaybackActiveTrackChanged, { index });
};

beforeEach(() => {
  __reset();
  jest.clearAllMocks();
  useWorkspaceStore.setState({ activeId: "ws1" });
  usePlayerStore.getState().setQueue([track("f1"), track("f2")], 0, "Playlist");
  stop = startPlaysReporter(() => useWorkspaceStore.getState().activeId);
  changeTo(0);
});
afterEach(() => { stop(); usePlayerStore.getState().clear(); });

describe("startPlaysReporter", () => {
  it("records once after 30 s", () => {
    progress(10);
    progress(20);
    expect(recordPlay).not.toHaveBeenCalled();
    progress(31);
    progress(61);
    progress(91);
    expect(recordPlay).toHaveBeenCalledTimes(1);
    expect(recordPlay).toHaveBeenCalledWith("ws1", "f1", "l1");
  });

  it("clears the Music queue when the server says Music is off", async () => {
    (recordPlay as jest.Mock).mockRejectedValueOnce(new ApiError("music_not_enabled", 404, undefined, undefined, { error: "music_not_enabled" }));
    progress(31);
    await new Promise((r) => setImmediate(r));
    expect(clearMusicQueue).toHaveBeenCalledTimes(1);
  });

  it("keeps the queue when a play fails for any other reason", async () => {
    (recordPlay as jest.Mock).mockRejectedValueOnce(new ApiError("offline", 0));
    progress(31);
    await new Promise((r) => setImmediate(r));
    expect(clearMusicQueue).not.toHaveBeenCalled();
  });

  it("does not count a seek as listening", () => {
    progress(5);
    progress(200);
    expect(recordPlay).not.toHaveBeenCalled();
  });

  it("counts again when the next track starts", () => {
    progress(31);
    changeTo(1);
    progress(31);
    expect(recordPlay).toHaveBeenCalledTimes(2);
    expect(recordPlay).toHaveBeenLastCalledWith("ws1", "f2", "l1");
  });

  it("ignores non-music tracks", () => {
    usePlayerStore.getState().setQueue([track("n1", false)], 0, "Folder");
    changeTo(0);
    progress(10);
    progress(20);
    progress(31);
    expect(recordPlay).not.toHaveBeenCalled();
  });

  it("pause/resume does not double count", () => {
    progress(31);
    __emit(Event.PlaybackState, { state: "paused" });
    __emit(Event.PlaybackState, { state: "playing" });
    // A retry/reload echo of the same track at the same index is not a new start.
    __emit(Event.PlaybackActiveTrackChanged, { index: 0 });
    progress(40);
    progress(70);
    expect(recordPlay).toHaveBeenCalledTimes(1);
  });

  it("clears music queue on workspace change", () => {
    useWorkspaceStore.setState({ activeId: "ws2" });
    expect(clearMusicQueue).toHaveBeenCalledTimes(1);
  });

  it("does not post an old workspace's play after a switch", () => {
    progress(10);
    useWorkspaceStore.setState({ activeId: "ws2" });
    progress(20);
    progress(31);
    expect(recordPlay).not.toHaveBeenCalled();
  });

  it("counts the same song tapped again (fresh queue, same index)", () => {
    progress(31);
    usePlayerStore.getState().setQueue([track("f1"), track("f2")], 0, "Playlist");
    changeTo(0);
    progress(31);
    expect(recordPlay).toHaveBeenCalledTimes(2);
  });

  it("counts a repeat-one restart signalled by a same-index track change", () => {
    progress(31);
    progress(61);
    progress(290);
    __emit(Event.PlaybackActiveTrackChanged, { index: 0 });
    progress(31);
    expect(recordPlay).toHaveBeenCalledTimes(2);
  });

  it("counts a one-song queue on repeat that jumps back to the top without a track change", () => {
    usePlayerStore.getState().setQueue([track("solo")], 0, "One");
    changeTo(0);
    progress(31);
    progress(290);
    progress(20);
    progress(40);
    expect(recordPlay).toHaveBeenCalledTimes(2);
    expect(recordPlay).toHaveBeenLastCalledWith("ws1", "solo", "l1");
  });

  it("still ignores a retry reload mid-track", () => {
    progress(31);
    progress(100);
    __emit(Event.PlaybackActiveTrackChanged, { index: 0 });
    progress(130);
    progress(160);
    expect(recordPlay).toHaveBeenCalledTimes(1);
  });

  it("a reset (no index) does not carry the count into the next start", () => {
    progress(20);
    __emit(Event.PlaybackActiveTrackChanged, { index: undefined });
    changeTo(0);
    progress(10);
    progress(25);
    expect(recordPlay).not.toHaveBeenCalled();
  });
});
