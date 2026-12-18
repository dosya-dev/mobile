import { Platform } from "react-native";
Platform.OS = "ios";

import TrackPlayer from "react-native-track-player";
import { installCarPlayBrowseScreen } from "./browseScreen";
import * as carplay from "react-native-carplay";
import * as bootstrap from "./bootstrap";
import * as browse from "./browse";
import * as recents from "./recents";
import * as artwork from "./artwork";
import * as controller from "@/player/controller";
import * as filesApi from "@/files/api";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { usePlayerStore } from "@/player/playerStore";
import { ApiError } from "@/api";
import * as musicApi from "@/music/api";
import * as workspaceApi from "@/workspace/api";
import { queryClient } from "@/lib/queryClient";
import * as appLockSession from "@/auth/appLockSession";

jest.mock("./bootstrap");
jest.mock("./browse");
jest.mock("./recents");
// A factory, not an automock: loading the real module pulls in expo-file-system, which keeps a handle open and jest never exits.
jest.mock("./artwork", () => ({ coverFileUri: jest.fn(async () => null), __resetArtworkForTests: jest.fn() }));
jest.mock("@/player/controller");
jest.mock("@/files/api");
jest.mock("@/music/api");
jest.mock("@/workspace/api");
jest.mock("@/auth/appLockSession", () => ({
  isAppLockEngaged: jest.fn(async () => false),
  onAppLockSessionChange: jest.fn(),
}));

const mockedCarplay = carplay as unknown as {
  CarPlay: any;
  __connect: Function;
  __reset: Function;
  __currentRoot: Function;
  __selectItem: Function;
  __stack: Function;
  __tabs: () => any[];
  __tab: (title: string) => any;
};

const folder = (id: string, name: string, file_count = 1) => ({
  id, name, created_at: 0, lock_mode: "none", file_count, is_synced: 0, is_hidden: 0, hidden_mode: "none",
});
const audio = (id: string, name: string) => ({
  id, name, size_bytes: 1, mime_type: "audio/mpeg", extension: "mp3", created_at: 0, updated_at: 0,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0,
});

/** The connect handler's async work needs a macrotask to settle (React Query fetches, per-branch catches). */
async function settle() {
  await new Promise((r) => setImmediate(r));
}

const rowsOf = (template: any) => (template.config.sections ?? []).flatMap((s: any) => s.items);
const headersOf = (template: any) => (template.config.sections ?? []).map((s: any) => s.header);
/** The signed-in root is a tab bar; these are its tabs. */
const library = () => mockedCarplay.__tab("Library");
const recentTab = () => mockedCarplay.__tab("Recent");
const musicTab = () => mockedCarplay.__tab("Music");
/** Every row the driver can see from the root, whichever shape the root has. */
const rootRows = () => {
  const root = mockedCarplay.__currentRoot();
  return root.config.templates ? root.config.templates.flatMap(rowsOf) : rowsOf(root);
};

async function connect() {
  installCarPlayBrowseScreen();
  await mockedCarplay.__connect();
  await settle();
}

describe("installCarPlayBrowseScreen", () => {
  beforeEach(() => {
    mockedCarplay.__reset();
    jest.clearAllMocks();
    (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("signed-in");
    (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(false);
    (recents.getCurrentPlayback as jest.Mock).mockResolvedValue(null);
    (recents.getRecent as jest.Mock).mockResolvedValue([]);
    (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [], audioFiles: [] });
    (artwork.coverFileUri as jest.Mock).mockResolvedValue(null);
    (controller.playSingleFile as jest.Mock).mockResolvedValue(true);
    queryClient.clear();
    (filesApi.getWorkspaces as jest.Mock).mockResolvedValue([{ id: "ws1", music_enabled: 1, e2ee_mode: 0 }]);
    (workspaceApi.getMyPermissions as jest.Mock).mockResolvedValue({ permissions: { access_music: false } });
    (musicApi.listMusic as jest.Mock).mockImplementation(async (_ws: string, kind: string) =>
      kind === "playlist"
        ? [{ id: "pl1", title: "Road mix", song_count: 12, duration_ms: 45 * 60_000, cover_file_id: "c1", cover_file_ids: [] }]
        : [{ id: "al1", title: "Night album", song_count: 1, duration_ms: 125 * 60_000, cover_file_id: null, cover_file_ids: ["c2"] }]);
    (musicApi.listItems as jest.Mock).mockResolvedValue({
      items: [
        { file_id: "s1", name: "a.mp3", extension: "mp3", size_bytes: 1, meta: null },
        { file_id: "s2", name: "b.mp3", extension: "mp3", size_bytes: 1, meta: null },
      ],
      hiddenCount: 0,
    });
    useWorkspaceStore.setState({ activeId: "ws1", hydrated: true } as any);
    usePlayerStore.setState({ playing: false, index: -1, queue: [] });
  });

  describe("the tab-bar root", () => {
    it("is a tab bar with Library and Recent, in that order, each with a system icon", async () => {
      await connect();
      const root = mockedCarplay.__currentRoot();
      expect(root).toBeInstanceOf((carplay as any).TabBarTemplate);
      expect(mockedCarplay.__tabs().map((x: any) => x.config.tabTitle)).toEqual(["Library", "Recent"]);
      expect(library().config.tabSystemImageName).toBe("folder");
      expect(recentTab().config.tabSystemImageName).toBe("clock");
    });

    it("tells CarPlay what to draw when a tab has no rows", async () => {
      await connect();
      expect(library().config.sections).toEqual([]);
      expect(library().config.emptyViewTitleVariants).toEqual(["No audio here"]);
      expect(library().config.emptyViewSubtitleVariants).toEqual(["Add music or recordings on your phone to hear them here."]);
      expect(recentTab().config.emptyViewTitleVariants).toEqual(["Nothing played yet"]);
    });
  });

  describe("Music tab", () => {
    beforeEach(() => {
      (workspaceApi.getMyPermissions as jest.Mock).mockResolvedValue({ permissions: { access_music: true } });
    });

    it("appears between Library and Recent only when Music is enabled", async () => {
      await connect();
      expect(mockedCarplay.__tabs().map((x: any) => x.config.tabTitle)).toEqual(["Library", "Music", "Recent"]);
      expect(headersOf(musicTab())).toEqual(["Playlists", "Music albums"]);
      expect(musicTab().config.tabSystemImageName).toBe("music.note.list");

      queryClient.clear();
      (workspaceApi.getMyPermissions as jest.Mock).mockResolvedValue({ permissions: { access_music: false } });
      mockedCarplay.__reset();
      await connect();
      expect(mockedCarplay.__tabs().map((x: any) => x.config.tabTitle)).toEqual(["Library", "Recent"]);
    });

    it("gives every list its song count, length and cover", async () => {
      (artwork.coverFileUri as jest.Mock).mockImplementation(async (id: string) => (id ? `file:///art/${id}.jpg` : null));
      await connect();
      const rows = rowsOf(musicTab());
      expect(rows[0]).toMatchObject({ text: "Road mix", detailText: "12 songs · 45 min", imgUrl: "file:///art/c1.jpg" });
      // An album without a chosen cover falls back to its first song's artwork.
      expect(rows[1]).toMatchObject({ text: "Night album", detailText: "1 song · 2 hr 5 min", imgUrl: "file:///art/c2.jpg" });
      expect(artwork.coverFileUri).toHaveBeenCalledWith("c1");
      expect(artwork.coverFileUri).toHaveBeenCalledWith("c2");
    });

    it("fails closed and keeps the root when the music fetch fails", async () => {
      (musicApi.listMusic as jest.Mock).mockRejectedValue(new Error("boom"));
      await connect();
      expect(musicTab()).toBeUndefined();
      expect(library()).toBeDefined();
    });

    /** Holds the playlist fetch so a test can act before Music arrives. */
    function holdMusic() {
      let release!: (v: any) => void;
      (musicApi.listMusic as jest.Mock).mockImplementation(
        (_ws: string, kind: string) =>
          new Promise((r) => {
            if (kind === "playlist") release = r;
            else r([]);
          }),
      );
      return (v: any) => release(v);
    }

    it("sets the root without waiting for Music, then slots the tab in once it resolves", async () => {
      const release = holdMusic();
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [folder("f1", "Podcasts")], audioFiles: [] });
      await connect();
      const first = mockedCarplay.__currentRoot();
      expect(mockedCarplay.__tabs().map((x: any) => x.config.tabTitle)).toEqual(["Library", "Recent"]);

      release([{ id: "pl1", title: "Road mix" }]);
      await settle();
      expect(mockedCarplay.__currentRoot()).toBe(first);
      expect(mockedCarplay.CarPlay.setRootTemplate).toHaveBeenCalledTimes(1);
      expect(mockedCarplay.__tabs().map((x: any) => x.config.tabTitle)).toEqual(["Library", "Music", "Recent"]);
    });

    it("adds Music without leaving the folder the driver is in", async () => {
      const release = holdMusic();
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [folder("f1", "Podcasts")], audioFiles: [] });
      await connect();
      const podcasts = rowsOf(library()).findIndex((r: any) => r.text === "Podcasts");
      await mockedCarplay.__selectItem(library(), podcasts);
      await settle();
      expect(mockedCarplay.__stack()).toHaveLength(2);

      release([{ id: "pl1", title: "Road mix" }]);
      await settle();
      expect(mockedCarplay.CarPlay.setRootTemplate).toHaveBeenCalledTimes(1);
      expect(mockedCarplay.__stack()).toHaveLength(2);
      const idx = rowsOf(musicTab()).findIndex((r: any) => r.text === "Road mix");
      await mockedCarplay.__selectItem(musicTab(), idx);
      expect(controller.playMusicQueue).toHaveBeenCalled();
    });

    it("never touches the locked root when Music resolves late", async () => {
      const release = holdMusic();
      const lockListener = () =>
        (appLockSession.onAppLockSessionChange as jest.Mock).mock.calls.at(-1)![0] as () => void;
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [folder("f1", "Tax 2025")], audioFiles: [] });
      await connect();

      (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(true);
      (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("locked");
      lockListener()();
      await settle();
      await settle();
      const locked = mockedCarplay.__currentRoot();

      release([{ id: "pl1", title: "Secret mix" }]);
      await settle();
      expect(mockedCarplay.__currentRoot()).toBe(locked);
      expect(rowsOf(locked).map((r: any) => r.text)).toEqual(["Unlock dosya.dev"]);
    });

    it("a failing music gate leaves the first root as is", async () => {
      (workspaceApi.getMyPermissions as jest.Mock).mockRejectedValue(new Error("offline"));
      await connect();
      const first = mockedCarplay.__currentRoot();
      await settle();
      expect(mockedCarplay.__currentRoot()).toBe(first);
      expect(musicTab()).toBeUndefined();
    });

    it("selecting a playlist plays its songs in order", async () => {
      await connect();
      const idx = rowsOf(musicTab()).findIndex((r: any) => r.text === "Road mix");
      await mockedCarplay.__selectItem(musicTab(), idx);
      expect(controller.playMusicQueue).toHaveBeenCalledWith(
        [expect.objectContaining({ fileId: "s1" }), expect.objectContaining({ fileId: "s2" })],
        "s1",
        "Road mix",
      );
    });
  });

  it("shows a sign-in row instead of browsing when there is no session", async () => {
    (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("signed-out");
    await connect();
    const rows = rowsOf(mockedCarplay.__currentRoot());
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toMatch(/Open dosya on your iPhone/);
  });

  // Strix 2026-12-01 F51: App lock covers the car too. While it is engaged
  // the head unit shows one inert row and no folder or file name.
  describe("App lock", () => {
    const names = () => rootRows().map((r: any) => r.text).join("\n");
    const lockListener = () =>
      (appLockSession.onAppLockSessionChange as jest.Mock).mock.calls.at(-1)![0] as () => void;

    beforeEach(() => {
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({
        folders: [folder("f1", "Tax 2025")],
        audioFiles: [audio("a1", "Salary review recording.mp3")],
      });
    });

    it("shows only an unlock row while locked, and lists nothing", async () => {
      (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("locked");
      await connect();

      const rows = rowsOf(mockedCarplay.__currentRoot());
      expect(rows).toHaveLength(1);
      expect(rows[0].text).toBe("Unlock dosya.dev");
      expect(browse.listBrowseLevel).not.toHaveBeenCalled();
      expect(recents.getRecent).not.toHaveBeenCalled();
      await mockedCarplay.__selectItem(mockedCarplay.__currentRoot(), 0);
      expect(controller.playFileQueue).not.toHaveBeenCalled();
    });

    it("a tap on a list built before the lock engaged plays nothing and takes the list down", async () => {
      await connect();
      const lib = library();
      const fileIndex = rowsOf(lib).findIndex((i: any) => i.text === "Salary review recording.mp3");

      (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(true);
      (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("locked");
      await mockedCarplay.__selectItem(lib, fileIndex);
      await settle();

      expect(controller.playFileQueue).not.toHaveBeenCalled();
      expect(names()).not.toContain("Salary review recording.mp3");
      expect(names()).not.toContain("Tax 2025");
    });

    it("swaps the listing out when the lock engages, and back when it opens", async () => {
      await connect();
      expect(names()).toContain("Tax 2025");

      (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(true);
      (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("locked");
      lockListener()();
      await settle();
      await settle();
      expect(names()).toBe("Unlock dosya.dev");

      (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(false);
      (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("signed-in");
      lockListener()();
      await settle();
      await settle();
      expect(names()).toContain("Tax 2025");
    });
  });

  describe("when a listing fails", () => {
    it("distinguishes a dead refresh token (401) from a network failure", async () => {
      (browse.listBrowseLevel as jest.Mock).mockRejectedValue(new ApiError("Unauthorized", 401));
      await connect();
      expect(rowsOf(library())[0].text).toMatch(/Reconnect on your iPhone/);
    });

    it("shows a generic message for a non-auth failure, and a tap tries again", async () => {
      (browse.listBrowseLevel as jest.Mock)
        .mockRejectedValueOnce(new Error("network down"))
        .mockResolvedValue({ folders: [folder("f1", "Podcasts")], audioFiles: [] });
      await connect();
      const row = rowsOf(library())[0];
      expect(row.text).toMatch(/Check your connection/);
      expect(row.detailText).toBe("Tap to try again");

      await mockedCarplay.__selectItem(library(), 0);
      await settle();
      expect(browse.listBrowseLevel).toHaveBeenCalledTimes(2);
      expect(rowsOf(library()).map((r: any) => r.text)).toEqual(["All audio", "Podcasts"]);
    });

    it("gives up on a listing after 15 s instead of waiting on the socket", async () => {
      jest.useFakeTimers();
      try {
        (browse.listBrowseLevel as jest.Mock).mockReturnValue(new Promise(() => {}));
        installCarPlayBrowseScreen();
        const connecting = mockedCarplay.__connect();
        await jest.advanceTimersByTimeAsync(14_999);
        expect(mockedCarplay.__currentRoot()).toBeUndefined();
        await jest.advanceTimersByTimeAsync(1);
        await connecting;
        await jest.runOnlyPendingTimersAsync();
        const row = rowsOf(library())[0];
        expect(row.text).toBe("dosya didn’t answer in time.");
        expect(row.detailText).toBe("Tap to try again");
      } finally {
        jest.useRealTimers();
      }
    });

    it("still shows Continue Listening and Recently Played when only the folder listing fails", async () => {
      // Regression test for task-5 review finding 1: Promise.all([...]) with no
      // per-item .catch() rejects as a whole the instant any member rejects, so
      // a listBrowseLevel failure was wiping out current/recent even though they
      // had already resolved with real data.
      (recents.getCurrentPlayback as jest.Mock).mockResolvedValue({
        workspaceId: "ws1",
        folderId: null,
        fileId: "cur1",
        title: "Currently Playing Episode",
        sourceName: "Personal",
        positionSeconds: 10,
        durationSeconds: 100,
        updatedAt: 0,
      });
      (recents.getRecent as jest.Mock).mockResolvedValue([
        { fileId: "r1", workspaceId: "ws1", folderId: null, title: "Recent Episode", sourceName: "Personal", updatedAt: 0 },
      ]);
      (browse.listBrowseLevel as jest.Mock).mockRejectedValue(new Error("network down"));
      await connect();

      const lib = rowsOf(library());
      expect(lib.some((r: any) => r.text === "Currently Playing Episode")).toBe(true);
      expect(lib.some((r: any) => /Check your connection/.test(r.text))).toBe(true);
      expect(rowsOf(recentTab()).map((r: any) => r.text)).toEqual(["Currently Playing Episode", "Recent Episode"]);
    });

    it("a folder that fails to list keeps its screen and retries in place", async () => {
      (browse.listBrowseLevel as jest.Mock)
        .mockResolvedValueOnce({ folders: [folder("f1", "Podcasts")], audioFiles: [] })
        .mockRejectedValueOnce(new Error("network down"))
        .mockResolvedValue({ folders: [], audioFiles: [audio("a1", "The Daily.mp3")] });
      await connect();
      await mockedCarplay.__selectItem(library(), 1);
      const pushedList = mockedCarplay.__stack()[1];
      expect(rowsOf(pushedList)[0].text).toMatch(/Check your connection/);

      await mockedCarplay.__selectItem(pushedList, 0);
      await settle();
      expect(mockedCarplay.__stack()).toHaveLength(2);
      expect(rowsOf(pushedList).map((r: any) => r.text)).toEqual(["The Daily.mp3"]);
    });
  });

  it("renders folders and audio files for the workspace root, and playing a file calls playFileQueue", async () => {
    (browse.listBrowseLevel as jest.Mock).mockResolvedValue({
      folders: [folder("f1", "Podcasts", 42)],
      audioFiles: [audio("a1", "The Daily.mp3")],
    });
    await connect();

    const items = rowsOf(library());
    expect(items.map((i: any) => i.text)).toEqual(["All audio", "Podcasts", "The Daily.mp3"]);
    expect(items[1].detailText).toBe("42 items");
    const fileIndex = items.findIndex((i: any) => i.text === "The Daily.mp3");

    await mockedCarplay.__selectItem(library(), fileIndex);
    expect(controller.playFileQueue).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "a1" })]),
      "a1",
      // Files at the workspace root have no enclosing folder to name them by
      // (unlike a pushed folder level, which uses folder.name) - "Personal" is
      // the real default workspace name every account is auto-created with,
      // mirroring the phone app's fallback (see FileBrowser.tsx's sourceName:
      // last breadcrumb, else workspace name).
      "Personal",
      { includeVideo: true },
    );
  });

  it("scopes Recently Played to the active workspace", async () => {
    await connect();
    expect(recents.getRecent).toHaveBeenCalledWith("ws1");
  });

  describe("All audio", () => {
    beforeEach(() => {
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({
        folders: [folder("f1", "Mobile Backup")],
        audioFiles: [],
      });
      (browse.listBrowseLevelDeep as jest.Mock).mockResolvedValue({
        audioFiles: [
          { file: audio("d1", "Top.mp3"), path: "" },
          { file: audio("d2", "Deep.mp3"), path: "iPhone 17 / Voice Memos" },
        ],
        truncated: false,
      });
    });

    it("reaches every track below the root in one tap, without walking the tree", async () => {
      await connect();
      expect(rowsOf(library())[0]).toMatchObject({ text: "All audio", showsDisclosureIndicator: true });
      await mockedCarplay.__selectItem(library(), 0);
      expect(browse.listBrowseLevelDeep).toHaveBeenCalledWith("ws1", null);
      const flat = mockedCarplay.__stack()[1];
      expect(flat.config.title).toBe("Personal");
      expect(rowsOf(flat).map((r: any) => [r.text, r.detailText])).toEqual([["Top.mp3", undefined], ["Deep.mp3", "iPhone 17 / Voice Memos"]]);
    });

    it("is offered inside a folder that has subfolders, and plays the flat list as one queue", async () => {
      await connect();
      await mockedCarplay.__selectItem(library(), 1);
      const inside = mockedCarplay.__stack()[1];
      expect(rowsOf(inside).map((r: any) => r.text)).toEqual(["All audio", "Mobile Backup"]);
      await mockedCarplay.__selectItem(inside, 0);
      expect(browse.listBrowseLevelDeep).toHaveBeenCalledWith("ws1", "f1");
      const flat = mockedCarplay.__stack()[2];
      await mockedCarplay.__selectItem(flat, 1);
      expect(controller.playFileQueue).toHaveBeenCalledWith(
        [expect.objectContaining({ id: "d1" }), expect.objectContaining({ id: "d2" })],
        "d2",
        "Mobile Backup",
        expect.objectContaining({ includeVideo: true }),
      );
    });

    it("names each flat-list track by the subfolder it came from", async () => {
      await connect();
      await mockedCarplay.__selectItem(library(), 0);
      const flat = mockedCarplay.__stack()[1];
      await mockedCarplay.__selectItem(flat, 1);
      const opts = (controller.playFileQueue as jest.Mock).mock.calls[0][3];
      expect(opts.artistFor({ id: "d1" })).toBe("Personal");
      expect(opts.artistFor({ id: "d2" })).toBe("Personal / iPhone 17 / Voice Memos");
    });

    it("is not offered where there is nothing to flatten", async () => {
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [], audioFiles: [audio("a1", "Loose.mp3")] });
      await connect();
      expect(rowsOf(library()).map((r: any) => r.text)).toEqual(["Loose.mp3"]);
    });
  });

  describe("resuming a saved track", () => {
    // I2/I3: history rows carry no folder context (folderId is always null), so
    // the old playFolder(folderId: null) fetched the workspace ROOT listing,
    // never found startFileId in it, and played whatever sat first at the root.
    // getFile + playSingleFile always plays the right file instead.
    beforeEach(() => {
      (recents.getCurrentPlayback as jest.Mock).mockResolvedValue({
        workspaceId: "ws1",
        folderId: null,
        fileId: "cur1",
        title: "Episode 42",
        sourceName: "Podcasts",
        positionSeconds: 137,
        durationSeconds: 900,
        updatedAt: 0,
      });
      (recents.getRecent as jest.Mock).mockResolvedValue([
        { fileId: "r1", workspaceId: "ws1", folderId: null, title: "Older Episode", sourceName: "Audiobooks", updatedAt: 0 },
      ]);
    });

    it("Continue Listening fetches the exact file and seeks to the saved position", async () => {
      (filesApi.getFile as jest.Mock).mockResolvedValue(audio("cur1", "Episode 42.mp3"));
      await connect();

      const index = rowsOf(library()).findIndex((r: any) => r.text === "Episode 42");
      await mockedCarplay.__selectItem(library(), index);

      expect(filesApi.getFile).toHaveBeenCalledWith("cur1");
      expect(controller.playSingleFile).toHaveBeenCalledWith(expect.objectContaining({ id: "cur1" }), "Podcasts", { includeVideo: true });
      expect(controller.playFolder).not.toHaveBeenCalled();
      expect(TrackPlayer.seekTo).toHaveBeenCalledWith(137);
    });

    it("Recently Played plays the exact file from the start, with no seek", async () => {
      (filesApi.getFile as jest.Mock).mockResolvedValue(audio("r1", "Older Episode.mp3"));
      await connect();

      const index = rowsOf(recentTab()).findIndex((r: any) => r.text === "Older Episode");
      await mockedCarplay.__selectItem(recentTab(), index);

      expect(filesApi.getFile).toHaveBeenCalledWith("r1");
      expect(controller.playSingleFile).toHaveBeenCalledWith(expect.objectContaining({ id: "r1" }), "Audiobooks", { includeVideo: true });
      expect(controller.playFolder).not.toHaveBeenCalled();
      expect(TrackPlayer.seekTo).not.toHaveBeenCalled();
    });

    it("does not throw when the saved file is gone", async () => {
      (filesApi.getFile as jest.Mock).mockRejectedValue(new ApiError("Not found", 404));
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      await connect();

      const index = rowsOf(library()).findIndex((r: any) => r.text === "Episode 42");
      await expect(mockedCarplay.__selectItem(library(), index)).resolves.toBeUndefined();
      expect(controller.playSingleFile).not.toHaveBeenCalled();
      expect(TrackPlayer.seekTo).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it("ignores a saved track from another workspace", async () => {
      (recents.getCurrentPlayback as jest.Mock).mockResolvedValue({
        workspaceId: "ws2", folderId: null, fileId: "x", title: "Elsewhere", sourceName: "Other", positionSeconds: 1, durationSeconds: 2, updatedAt: 0,
      });
      await connect();
      expect(rootRows().some((r: any) => r.text === "Elsewhere")).toBe(false);
    });
  });

  describe("template stack depth guard", () => {
    // I5: Apple caps the stack at 5 templates and pushTemplate is a void bridge
    // call, so a push past the cap fails with nothing observable from JS. The
    // tab-bar root and two pushed levels leave room for Now Playing and its
    // Up Next list.
    beforeEach(() => {
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({
        folders: [folder("f1", "Level")],
        audioFiles: [],
      });
      (browse.listBrowseLevelDeep as jest.Mock).mockResolvedValue({
        audioFiles: [
          { file: audio("d1", "Top.mp3"), path: "" },
          { file: audio("d2", "Deep.mp3"), path: "Season 1 / Bonus" },
        ],
        truncated: false,
      });
    });

    /** Opens the folder row (the row after "All audio") `levels` times. */
    async function connectAndDescend(levels: number) {
      await connect();
      let template = library();
      for (let i = 0; i < levels; i++) {
        await mockedCarplay.__selectItem(template, 1);
        const stack = mockedCarplay.__stack();
        template = stack[stack.length - 1];
      }
      return template;
    }

    it("browses one folder level below the root as a plain folder list", async () => {
      const deepest = await connectAndDescend(1);
      expect(mockedCarplay.__stack()).toHaveLength(2);
      expect(rowsOf(deepest).map((r: any) => r.text)).toEqual(["All audio", "Level"]);
      expect(browse.listBrowseLevelDeep).not.toHaveBeenCalled();
    });

    it("shows the second level flattened: every audio file below it, with the subfolder path, instead of unopenable folder rows", async () => {
      const deepest = await connectAndDescend(2);
      expect(mockedCarplay.__stack()).toHaveLength(3);
      expect(browse.listBrowseLevelDeep).toHaveBeenCalledWith("ws1", "f1");
      const rows = rowsOf(deepest);
      expect(rows.map((r: any) => r.text)).toEqual(["Top.mp3", "Deep.mp3"]);
      expect(rows[0].detailText).toBeUndefined();
      expect(rows[1].detailText).toBe("Season 1 / Bonus");
      expect(rows.some((r: any) => /Too many nested folders/.test(r.text))).toBe(false);

      await mockedCarplay.__selectItem(deepest, 1);
      expect(controller.playFileQueue).toHaveBeenCalledWith(
        [expect.objectContaining({ id: "d1" }), expect.objectContaining({ id: "d2" })],
        "d2",
        "Level",
        expect.objectContaining({ includeVideo: true }),
      );
    });

    it("says when the flattened list was cut short", async () => {
      (browse.listBrowseLevelDeep as jest.Mock).mockResolvedValue({
        audioFiles: [{ file: audio("d1", "Top.mp3"), path: "" }],
        truncated: true,
      });
      const deepest = await connectAndDescend(2);
      const rows = rowsOf(deepest);
      expect(rows).toHaveLength(2);
      expect(rows[1].text).toMatch(/Too many nested folders/);
    });

    it("frees a slot again once the driver backs out of a folder", async () => {
      const deepest = await connectAndDescend(1);
      // react-native-carplay fires onBackButtonPressed before popping; without
      // that hook the counter would be a one-way ratchet and every folder would
      // read flattened for the rest of the drive.
      deepest.config.onBackButtonPressed();
      await mockedCarplay.__selectItem(library(), 1);
      const next = mockedCarplay.__stack();
      expect(rowsOf(next[next.length - 1]).map((r: any) => r.text)).toEqual(["All audio", "Level"]);
      expect(browse.listBrowseLevelDeep).not.toHaveBeenCalled();
    });

    it("hands CarPlay an empty list, not an empty section, for a folder with nothing in it", async () => {
      (browse.listBrowseLevel as jest.Mock)
        .mockResolvedValueOnce({ folders: [folder("f1", "Camera Roll")], audioFiles: [] })
        .mockResolvedValue({ folders: [], audioFiles: [] });
      const deepest = await connectAndDescend(1);
      expect(deepest.config.sections).toEqual([]);
      expect(deepest.config.emptyViewTitleVariants).toEqual(["No audio here"]);
    });
  });

  describe("row details", () => {
    beforeEach(() => {
      (recents.getCurrentPlayback as jest.Mock).mockResolvedValue({
        workspaceId: "ws1",
        folderId: null,
        fileId: "cur1",
        title: "The Long Way Home.mp3",
        sourceName: "Podcasts",
        positionSeconds: 42,
        durationSeconds: 100,
        updatedAt: 0,
      });
      (recents.getRecent as jest.Mock).mockResolvedValue([
        { fileId: "cur1", workspaceId: "ws1", folderId: null, title: "The Long Way Home.mp3", sourceName: "Podcasts", updatedAt: 0 },
        { fileId: "r1", workspaceId: "ws1", folderId: null, title: "Episode 2.mp3", sourceName: "Podcasts", updatedAt: 0 },
      ]);
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({
        folders: [folder("f1", "Podcasts")],
        audioFiles: [audio("a1", "Loose.mp3")],
      });
    });

    it("groups Library into Continue Listening and Your folders, and Recent into one list", async () => {
      await connect();
      const lib = library().config.sections;
      expect(lib.map((s: any) => s.header)).toEqual(["Continue Listening", "Your folders"]);
      expect(lib[0].items.map((i: any) => i.text)).toEqual(["The Long Way Home.mp3"]);
      expect(lib[1].items.map((i: any) => i.text)).toEqual(["All audio", "Podcasts", "Loose.mp3"]);
      // The resumable track leads Recent and is not repeated below it.
      expect(headersOf(recentTab())).toEqual(["Recently Played"]);
      expect(rowsOf(recentTab()).map((i: any) => i.text)).toEqual(["The Long Way Home.mp3", "Episode 2.mp3"]);
    });

    it("drops the history rows when there is nothing to resume", async () => {
      (recents.getCurrentPlayback as jest.Mock).mockResolvedValue(null);
      (recents.getRecent as jest.Mock).mockResolvedValue([]);
      await connect();
      expect(headersOf(library())).toEqual(["Your folders"]);
      expect(recentTab().config.sections).toEqual([]);
    });

    it("gives every row a thumbnail: folder icon for folders, audio icon for tracks", async () => {
      await connect();
      const sections = library().config.sections;
      const [allAudio, folderRow, trackRow] = sections[1].items;
      expect(folderRow.image).toBeDefined();
      expect(trackRow.image).toBeDefined();
      expect(folderRow.image).not.toEqual(trackRow.image);
      expect(allAudio.image).toEqual(trackRow.image);
      expect(sections[0].items[0].image).toEqual(trackRow.image);
      expect(folderRow.showsDisclosureIndicator).toBe(true);
    });

    it("draws the saved position as a progress bar under Continue Listening, in both tabs", async () => {
      await connect();
      expect(library().config.sections[0].items[0].playbackProgress).toBeCloseTo(0.42);
      const recent = rowsOf(recentTab());
      expect(recent[0].playbackProgress).toBeCloseTo(0.42);
      expect(recent[1].playbackProgress).toBeUndefined();
    });

    it("marks the row of the track the phone is playing and follows the player", async () => {
      usePlayerStore.setState({ playing: true, index: 0, queue: [{ fileId: "a1", title: "Loose", artist: "", extension: "mp3", sizeBytes: 1, modifiedAt: 0 }] });
      await connect();
      const items = () => rootRows();
      expect(items().find((i: any) => i.text === "Loose.mp3").isPlaying).toBe(true);
      expect(items().find((i: any) => i.text === "Podcasts").isPlaying).toBe(false);
      expect(items().find((i: any) => i.text === "The Long Way Home.mp3").isPlaying).toBe(false);

      usePlayerStore.setState({ playing: true, index: 0, queue: [{ fileId: "cur1", title: "Long", artist: "", extension: "mp3", sizeBytes: 1, modifiedAt: 0 }] });
      expect(items().find((i: any) => i.text === "Loose.mp3").isPlaying).toBe(false);
      expect(items().filter((i: any) => i.text === "The Long Way Home.mp3").every((i: any) => i.isPlaying)).toBe(true);
      // Redrawing the rows must not lose the progress bar.
      expect(items().find((i: any) => i.text === "The Long Way Home.mp3").playbackProgress).toBeCloseTo(0.42);

      usePlayerStore.setState({ playing: false });
      expect(items().some((i: any) => i.isPlaying)).toBe(false);
    });
  });
});
