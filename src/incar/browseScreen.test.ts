import { Platform } from "react-native";
Platform.OS = "ios";

import TrackPlayer from "react-native-track-player";
import { installCarPlayBrowseScreen } from "./browseScreen";
import * as carplay from "react-native-carplay";
import * as bootstrap from "./bootstrap";
import * as browse from "./browse";
import * as recents from "./recents";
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
jest.mock("@/player/controller");
jest.mock("@/files/api");
jest.mock("@/music/api");
jest.mock("@/workspace/api");
jest.mock("@/auth/appLockSession", () => ({
  isAppLockEngaged: jest.fn(async () => false),
  onAppLockSessionChange: jest.fn(),
}));

const mockedCarplay = carplay as unknown as {
  __connect: Function;
  __reset: Function;
  __currentRoot: Function;
  __selectItem: Function;
  __stack: Function;
};

const folder = (id: string, name: string) => ({
  id, name, created_at: 0, lock_mode: "none", file_count: 1, is_synced: 0, is_hidden: 0, hidden_mode: "none",
});
const audio = (id: string, name: string) => ({
  id, name, size_bytes: 1, mime_type: "audio/mpeg", extension: "mp3", created_at: 0, updated_at: 0,
  current_version: 1, lock_mode: "none", share_count: 0, comment_count: 0,
});

/** The connect handler's async work needs three microtask ticks to settle - see the comment in the 401 test. */
async function settle() {
  // A macrotask: the connect handler now also awaits React Query fetches
  // (Music gate), whose microtask depth is not worth counting.
  await new Promise((r) => setImmediate(r));
}

const rowsOf = (template: any) => template.config.sections.flatMap((s: any) => s.items);

describe("installCarPlayBrowseScreen", () => {
  beforeEach(() => {
    mockedCarplay.__reset();
    jest.clearAllMocks();
    (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("signed-in");
    (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(false);
    (recents.getCurrentPlayback as jest.Mock).mockResolvedValue(null);
    (recents.getRecent as jest.Mock).mockResolvedValue([]);
    (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [], audioFiles: [] });
    (controller.playSingleFile as jest.Mock).mockResolvedValue(true);
    queryClient.clear();
    (filesApi.getWorkspaces as jest.Mock).mockResolvedValue([{ id: "ws1", music_enabled: 1, e2ee_mode: 0 }]);
    (workspaceApi.getMyPermissions as jest.Mock).mockResolvedValue({ permissions: { access_music: false } });
    (musicApi.listMusic as jest.Mock).mockImplementation(async (_ws: string, kind: string) =>
      kind === "playlist" ? [{ id: "pl1", title: "Road mix" }] : [{ id: "al1", title: "Night album" }]);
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

  describe("Music sections", () => {
    beforeEach(() => {
      (workspaceApi.getMyPermissions as jest.Mock).mockResolvedValue({ permissions: { access_music: true } });
    });
    const headers = () => mockedCarplay.__currentRoot().config.sections.map((x: any) => x.header);

    it("music sections appear only when enabled", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      expect(headers()).toEqual(expect.arrayContaining(["Playlists", "Music albums"]));
      expect(headers().indexOf("Playlists")).toBeLessThan(headers().indexOf("Music albums"));
      expect(JSON.stringify(mockedCarplay.__currentRoot().config.sections.filter((x: any) => x.header === "Playlists"))).not.toContain('"image"');

      queryClient.clear();
      (workspaceApi.getMyPermissions as jest.Mock).mockResolvedValue({ permissions: { access_music: false } });
      mockedCarplay.__reset();
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      expect(headers()).not.toContain("Playlists");
      expect(headers()).not.toContain("Music albums");
    });

    it("fails closed and keeps the root when the music fetch fails", async () => {
      (musicApi.listMusic as jest.Mock).mockRejectedValue(new Error("boom"));
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      expect(headers()).not.toContain("Playlists");
      expect(headers()).toContain("Your folders");
    });

    it("sets the root without waiting for Music, then adds the sections once it resolves", async () => {
      let release!: (v: any) => void;
      (musicApi.listMusic as jest.Mock).mockImplementation(
        (_ws: string, kind: string) =>
          new Promise((r) => {
            if (kind === "playlist") release = r;
            else r([]);
          }),
      );
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [folder("f1", "Podcasts")], audioFiles: [] });
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const first = mockedCarplay.__currentRoot();
      expect(rowsOf(first).map((r: any) => r.text)).toEqual(["Podcasts"]);
      expect(headers()).not.toContain("Playlists");

      release([{ id: "pl1", title: "Road mix" }]);
      await settle();
      expect(mockedCarplay.__currentRoot()).toBe(first);
      const hs = headers();
      expect(hs.indexOf("Playlists")).toBeGreaterThan(-1);
      expect(hs.indexOf("Playlists")).toBeLessThan(hs.indexOf("Your folders"));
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

    it("adds Music in place without leaving the folder the driver is in", async () => {
      const release = holdMusic();
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [folder("f1", "Podcasts")], audioFiles: [] });
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const root = mockedCarplay.__currentRoot();
      await mockedCarplay.__selectItem(root, 0);
      await settle();
      expect(mockedCarplay.__stack()).toHaveLength(2);

      release([{ id: "pl1", title: "Road mix" }]);
      await settle();
      expect(carplay.CarPlay.setRootTemplate).toHaveBeenCalledTimes(1);
      expect(mockedCarplay.__stack()).toHaveLength(2);
      expect(root.config.sections.map((x: any) => x.header)).toContain("Playlists");
      // Row indices still line up after the update.
      const idx = rowsOf(root).findIndex((r: any) => r.text === "Road mix");
      await mockedCarplay.__selectItem(root, idx);
      expect(controller.playMusicQueue).toHaveBeenCalled();
    });

    it("never overwrites the locked root when Music resolves late", async () => {
      const release = holdMusic();
      const lockListener = () =>
        (appLockSession.onAppLockSessionChange as jest.Mock).mock.calls.at(-1)![0] as () => void;
      (browse.listBrowseLevel as jest.Mock).mockResolvedValue({ folders: [folder("f1", "Tax 2025")], audioFiles: [] });
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();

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

    it("a failing music fetch leaves the first root as is", async () => {
      (workspaceApi.getMyPermissions as jest.Mock).mockRejectedValue(new Error("offline"));
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const first = mockedCarplay.__currentRoot();
      await settle();
      expect(mockedCarplay.__currentRoot()).toBe(first);
      expect(headers()).toContain("Your folders");
    });

    it("selecting a playlist plays its songs in order", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const idx = rowsOf(mockedCarplay.__currentRoot()).findIndex((r: any) => r.text === "Road mix");
      await mockedCarplay.__selectItem(mockedCarplay.__currentRoot(), idx);
      expect(controller.playMusicQueue).toHaveBeenCalledWith(
        [expect.objectContaining({ fileId: "s1" }), expect.objectContaining({ fileId: "s2" })],
        "s1",
        "Road mix",
      );
    });
  });

  it("shows a sign-in row instead of browsing when there is no session", async () => {
    (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("signed-out");
    installCarPlayBrowseScreen();
    await mockedCarplay.__connect();
    await Promise.resolve(); // let the connect handler's async work settle
    await Promise.resolve();

    const rows = rowsOf(mockedCarplay.__currentRoot());
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toMatch(/Open dosya on your iPhone/);
  });

  // Strix 2026-12-01 F51: App lock covers the car too. While it is engaged
  // the head unit shows one inert row and no folder or file name.
  describe("App lock", () => {
    const names = () => rowsOf(mockedCarplay.__currentRoot()).map((r: any) => r.text).join("\n");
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
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();

      const rows = rowsOf(mockedCarplay.__currentRoot());
      expect(rows).toHaveLength(1);
      expect(rows[0].text).toBe("Unlock dosya.dev");
      expect(browse.listBrowseLevel).not.toHaveBeenCalled();
      expect(recents.getRecent).not.toHaveBeenCalled();
      await mockedCarplay.__selectItem(mockedCarplay.__currentRoot(), 0);
      expect(controller.playFileQueue).not.toHaveBeenCalled();
    });

    it("a tap on a list built before the lock engaged plays nothing and takes the list down", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const root = mockedCarplay.__currentRoot();
      const fileIndex = rowsOf(root).findIndex((i: any) => i.text === "Salary review recording.mp3");

      (appLockSession.isAppLockEngaged as jest.Mock).mockResolvedValue(true);
      (bootstrap.hydrateForCarPlay as jest.Mock).mockResolvedValue("locked");
      await mockedCarplay.__selectItem(root, fileIndex);
      await settle();

      expect(controller.playFileQueue).not.toHaveBeenCalled();
      expect(names()).not.toContain("Salary review recording.mp3");
      expect(names()).not.toContain("Tax 2025");
    });

    it("swaps the listing out when the lock engages, and back when it opens", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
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

  it("distinguishes a dead refresh token (401) from a network failure while browsing", async () => {
    (browse.listBrowseLevel as jest.Mock).mockRejectedValue(new ApiError("Unauthorized", 401));
    installCarPlayBrowseScreen();
    await mockedCarplay.__connect();
    // A 3rd tick: each Promise.all branch now has its own .catch() (task-5
    // review finding 1), and .catch() adds one more microtask hop before
    // Promise.all's slowest branch can settle - measured empirically via a
    // scratch tick-counting harness, not asserted from first principles.
    await settle();

    expect(rowsOf(mockedCarplay.__currentRoot())[0].text).toMatch(/Reconnect on your iPhone/);
  });

  it("shows a generic message for a non-auth failure while browsing", async () => {
    (browse.listBrowseLevel as jest.Mock).mockRejectedValue(new Error("network down"));
    installCarPlayBrowseScreen();
    await mockedCarplay.__connect();
    await settle();

    expect(rowsOf(mockedCarplay.__currentRoot())[0].text).toMatch(/Check your connection/);
  });

  it("still shows Continue Listening and Recently Played when only the folder listing fails", async () => {
    // Regression test for task-5 review finding 1: Promise.all([...]) with no
    // per-item .catch() rejects as a whole the instant any member rejects, so
    // a listBrowseLevel failure was wiping out current/recent even though they
    // had already resolved with real data. Each branch now catches its own
    // failure so a folder-listing error only produces one error row alongside
    // the still-present Continue Listening / Recently Played rows.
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

    installCarPlayBrowseScreen();
    await mockedCarplay.__connect();
    await settle();

    const rows = rowsOf(mockedCarplay.__currentRoot());
    expect(rows.some((r: any) => r.text === "Currently Playing Episode")).toBe(true);
    expect(rows.some((r: any) => r.text === "Recent Episode")).toBe(true);
    expect(rows.some((r: any) => /Check your connection/.test(r.text))).toBe(true);
  });

  it("renders folders and audio files for the workspace root, and playing a file calls playFileQueue", async () => {
    (browse.listBrowseLevel as jest.Mock).mockResolvedValue({
      folders: [folder("f1", "Podcasts")],
      audioFiles: [audio("a1", "The Daily.mp3")],
    });
    installCarPlayBrowseScreen();
    await mockedCarplay.__connect();
    await settle();

    const root = mockedCarplay.__currentRoot();
    const items = rowsOf(root);
    const fileIndex = items.findIndex((i: any) => i.text === "The Daily.mp3");
    expect(fileIndex).toBeGreaterThanOrEqual(0);

    await mockedCarplay.__selectItem(root, fileIndex);
    expect(controller.playFileQueue).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "a1" })]),
      "a1",
      // Files at the workspace root have no enclosing folder to name them by
      // (unlike a pushed folder level, which uses folder.name) - "Personal" is
      // the real default workspace name every account is auto-created with,
      // mirroring the phone app's fallback (see FileBrowser.tsx's sourceName:
      // last breadcrumb, else workspace name). Not "Podcasts" - that's just
      // this suite's stock fixture folder name, an unrelated sibling of the
      // file in this level's listing.
      "Personal",
    );
  });

  it("scopes Recently Played to the active workspace", async () => {
    installCarPlayBrowseScreen();
    await mockedCarplay.__connect();
    await settle();

    expect(recents.getRecent).toHaveBeenCalledWith("ws1");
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
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();

      const root = mockedCarplay.__currentRoot();
      const index = rowsOf(root).findIndex((r: any) => r.text === "Episode 42");
      await mockedCarplay.__selectItem(root, index);

      expect(filesApi.getFile).toHaveBeenCalledWith("cur1");
      expect(controller.playSingleFile).toHaveBeenCalledWith(
        expect.objectContaining({ id: "cur1" }),
        "Podcasts",
      );
      expect(controller.playFolder).not.toHaveBeenCalled();
      expect(TrackPlayer.seekTo).toHaveBeenCalledWith(137);
    });

    it("Recently Played plays the exact file from the start, with no seek", async () => {
      (filesApi.getFile as jest.Mock).mockResolvedValue(audio("r1", "Older Episode.mp3"));
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();

      const root = mockedCarplay.__currentRoot();
      const index = rowsOf(root).findIndex((r: any) => r.text === "Older Episode");
      await mockedCarplay.__selectItem(root, index);

      expect(filesApi.getFile).toHaveBeenCalledWith("r1");
      expect(controller.playSingleFile).toHaveBeenCalledWith(
        expect.objectContaining({ id: "r1" }),
        "Audiobooks",
      );
      expect(controller.playFolder).not.toHaveBeenCalled();
      expect(TrackPlayer.seekTo).not.toHaveBeenCalled();
    });

    it("does not throw when the saved file is gone", async () => {
      (filesApi.getFile as jest.Mock).mockRejectedValue(new ApiError("Not found", 404));
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();

      const root = mockedCarplay.__currentRoot();
      const index = rowsOf(root).findIndex((r: any) => r.text === "Episode 42");
      await expect(mockedCarplay.__selectItem(root, index)).resolves.toBeUndefined();
      expect(controller.playSingleFile).not.toHaveBeenCalled();
      expect(TrackPlayer.seekTo).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  describe("template stack depth guard", () => {
    // I5: Apple caps the stack at 5 templates and pushTemplate is a void bridge
    // call, so a push past the cap fails with nothing observable from JS.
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

    async function connectAndDescend(levels: number) {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      let template = mockedCarplay.__currentRoot();
      for (let i = 0; i < levels; i++) {
        await mockedCarplay.__selectItem(template, 0);
        const stack = mockedCarplay.__stack();
        template = stack[stack.length - 1];
      }
      return template;
    }

    it("browses two folder levels below the root as plain folder lists", async () => {
      const deepest = await connectAndDescend(2);
      expect(mockedCarplay.__stack()).toHaveLength(3);
      expect(rowsOf(deepest)[0].text).toBe("Level");
      expect(browse.listBrowseLevelDeep).not.toHaveBeenCalled();
    });

    it("shows the third level flattened: every audio file below it, with the subfolder path, instead of unopenable folder rows", async () => {
      const deepest = await connectAndDescend(3);
      // Root + 3 pushed levels: the 5th slot stays free for Now Playing.
      expect(mockedCarplay.__stack()).toHaveLength(4);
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
      );
    });

    it("says when the flattened list was cut short", async () => {
      (browse.listBrowseLevelDeep as jest.Mock).mockResolvedValue({
        audioFiles: [{ file: audio("d1", "Top.mp3"), path: "" }],
        truncated: true,
      });
      const deepest = await connectAndDescend(3);
      const rows = rowsOf(deepest);
      expect(rows).toHaveLength(2);
      expect(rows[1].text).toMatch(/Too many nested folders/);
    });

    it("frees a slot again once the driver backs out of a folder", async () => {
      const deepest = await connectAndDescend(2);
      // react-native-carplay fires onBackButtonPressed before popping; without
      // that hook the counter would be a one-way ratchet and every folder would
      // read flattened for the rest of the drive.
      deepest.config.onBackButtonPressed();
      const stack = mockedCarplay.__stack();
      await mockedCarplay.__selectItem(stack[stack.length - 2], 0);
      const next = mockedCarplay.__stack();
      expect(rowsOf(next[next.length - 1])[0].text).toBe("Level");
      expect(browse.listBrowseLevelDeep).not.toHaveBeenCalled();
    });
  });

  describe("matching the dosya.dev/carplay mock-up", () => {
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

    it("groups the root into Continue Listening, Recently Played and Your folders sections", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const sections = mockedCarplay.__currentRoot().config.sections;
      expect(sections.map((s: any) => s.header)).toEqual(["Continue Listening", "Recently Played", "Your folders"]);
      expect(sections[0].items.map((i: any) => i.text)).toEqual(["The Long Way Home.mp3"]);
      // The resumable track is not repeated under Recently Played.
      expect(sections[1].items.map((i: any) => i.text)).toEqual(["Episode 2.mp3"]);
      expect(sections[2].items.map((i: any) => i.text)).toEqual(["Podcasts", "Loose.mp3"]);
    });

    it("drops the history sections when there is nothing to resume", async () => {
      (recents.getCurrentPlayback as jest.Mock).mockResolvedValue(null);
      (recents.getRecent as jest.Mock).mockResolvedValue([]);
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const sections = mockedCarplay.__currentRoot().config.sections;
      expect(sections.map((s: any) => s.header)).toEqual(["Your folders"]);
    });

    it("gives every row a thumbnail: folder icon for folders, audio icon for tracks", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const sections = mockedCarplay.__currentRoot().config.sections;
      const folderRow = sections[2].items[0];
      const trackRow = sections[2].items[1];
      expect(folderRow.image).toBeDefined();
      expect(trackRow.image).toBeDefined();
      expect(folderRow.image).not.toEqual(trackRow.image);
      expect(sections[0].items[0].image).toEqual(trackRow.image);
      expect(folderRow.showsDisclosureIndicator).toBe(true);
    });

    it("draws the saved position as a progress bar under Continue Listening", async () => {
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const root = mockedCarplay.__currentRoot();
      expect(root.config.sections[0].items[0].playbackProgress).toBeCloseTo(0.42);
      // CPListItem only takes progress through an update after creation.
      expect(root.config.sections[1].items[0].playbackProgress).toBeUndefined();
    });

    it("marks the row of the track the phone is playing and follows the player", async () => {
      usePlayerStore.setState({ playing: true, index: 0, queue: [{ fileId: "a1", title: "Loose", artist: "", extension: "mp3", sizeBytes: 1, modifiedAt: 0 }] });
      installCarPlayBrowseScreen();
      await mockedCarplay.__connect();
      await settle();
      const root = mockedCarplay.__currentRoot();
      const items = () => root.config.sections.flatMap((s: any) => s.items);
      expect(items().find((i: any) => i.text === "Loose.mp3").isPlaying).toBe(true);
      expect(items().find((i: any) => i.text === "Podcasts").isPlaying).toBe(false);
      expect(items().find((i: any) => i.text === "The Long Way Home.mp3").isPlaying).toBe(false);

      usePlayerStore.setState({ playing: true, index: 0, queue: [{ fileId: "cur1", title: "Long", artist: "", extension: "mp3", sizeBytes: 1, modifiedAt: 0 }] });
      expect(items().find((i: any) => i.text === "Loose.mp3").isPlaying).toBe(false);
      expect(items().find((i: any) => i.text === "The Long Way Home.mp3").isPlaying).toBe(true);
      // Redrawing the rows must not lose the progress bar.
      expect(items().find((i: any) => i.text === "The Long Way Home.mp3").playbackProgress).toBeCloseTo(0.42);

      usePlayerStore.setState({ playing: false });
      expect(items().some((i: any) => i.isPlaying)).toBe(false);
    });
  });
});
