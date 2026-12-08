import TrackPlayer from "react-native-track-player";
import type { ImageSourcePropType } from "react-native";
import { onLocaleChange, t } from "@/lib/i18n";
import { isCarPlaySupported, getCarPlayModule } from "./carplayNative";
import { hydrateForCarPlay } from "./bootstrap";
import { listBrowseLevel, listBrowseLevelDeep } from "./browse";
import type { BrowseLevel, DeepBrowseLevel } from "./browse";
import { getCurrentPlayback, getRecent } from "./recents";
import { playFileQueue, playMusicQueue, playSingleFile } from "@/player/controller";
import { queryClient } from "@/lib/queryClient";
import { getWorkspaces } from "@/files/api";
import { getMyPermissions } from "@/workspace/api";
import { listMusic, listItems } from "@/music/api";
import type { MusicKind, MusicList } from "@/music/api";
import { isPlayableTrack, musicItemToTrack } from "@/music/tracks";
import { musicEnabledFor } from "@/music/useMusicEnabled";
import { usePlayerStore } from "@/player/playerStore";
import { getFile } from "@/files/api";
import { ApiError } from "@/api";
import { isAppLockEngaged, onAppLockSessionChange } from "@/auth/appLockSession";
import type { FileItem, FolderItem } from "@/files/types";

// TODO(android-auto follow-up spec): the active workspace should come from a
// shared incar-scope accessor once Android Auto reuses this module; for v1
// CarPlay reads it directly off the same store the phone UI uses.
import { useWorkspaceStore } from "@/files/workspaceStore";

// Row thumbnails, drawn to match the CarPlay mock on dosya.dev/carplay: a
// rounded dark square with a line glyph. CPListItem scales them to its own
// maximumImageSize, so one 40 pt source at 1x/2x/3x is enough.
const folderIcon = require("../../assets/carplay/folder.png") as ImageSourcePropType;
const audioIcon = require("../../assets/carplay/audio.png") as ImageSourcePropType;

interface RowItem {
  text: string;
  detailText?: string;
  image?: ImageSourcePropType;
  showsDisclosureIndicator?: boolean;
  /** Set on a track row so the "now playing" indicator can follow the player. */
  fileId?: string;
  /** 0..1, drawn as a progress bar under the row (Continue Listening). */
  playbackProgress?: number;
  onSelect: () => Promise<void>;
}

interface Section {
  header?: string;
  rows: RowItem[];
}

/**
 * Apple caps a non-navigation app's CarPlay template stack at 5, and
 * `CarPlay.pushTemplate` is a void bridge call - a push past the cap fails
 * natively with nothing observable from JS, so tapping a too-deep folder would
 * simply do nothing at all for the driver. Browsing is therefore capped at 4
 * templates (root + 3 pushed folder levels). The deepest level shows the whole
 * subtree below it as one flat list rather than folder rows that could not be
 * opened, and the 5th slot stays free for the Now Playing screen.
 */
const MAX_TEMPLATE_DEPTH = 4;

function toListItem(row: RowItem, playingFileId: string | null) {
  return {
    text: row.text,
    detailText: row.detailText,
    image: row.image,
    showsDisclosureIndicator: row.showsDisclosureIndicator,
    isPlaying: row.fileId !== undefined && row.fileId === playingFileId,
    playbackProgress: row.playbackProgress,
  };
}

function toListSections(sections: Section[], playingFileId: string | null) {
  return sections.map((s) => ({ header: s.header, items: s.rows.map((r) => toListItem(r, playingFileId)) }));
}

/** The track the phone's player is on right now, or null when it is paused or idle. */
function currentlyPlayingFileId(): string | null {
  const { playing, queue, index } = usePlayerStore.getState();
  if (!playing) return null;
  return queue[index]?.fileId ?? null;
}

async function playFolderFile(files: FileItem[], startFileId: string, sourceName: string): Promise<void> {
  await playFileQueue(files, startFileId, sourceName);
}

/**
 * Resumes one saved track (Continue Listening / Recently Played).
 *
 * Deliberately NOT `playFolder`: history rows carry no folder context
 * (`PlayerTrack` has no folder id, so historyHooks.ts persists `folderId: null`),
 * and `playFolder(folderId: null)` fetches the WORKSPACE ROOT listing, fails to
 * find `startFileId` in it, and plays whatever happens to sit first at the root
 * - i.e. the wrong file. `getFile` needs no folder context at all, so this plays
 * exactly the saved track, solo. The trade is losing "resume the rest of the
 * folder queue" until folder context is threaded through PlayerTrack.
 *
 * `seekToSeconds` is only ever non-null for Continue Listening; Recently Played
 * entries carry no position and correctly start at 0:00.
 */
async function resumeSavedTrack(
  fileId: string,
  sourceName: string,
  seekToSeconds: number | null,
): Promise<void> {
  let file: FileItem;
  try {
    file = await getFile(fileId);
  } catch (e) {
    // Deleted, moved out of reach, or offline: there is no modal to show while
    // driving (spec Non-goals), so this stays a no-op rather than throwing out
    // of the tap handler.
    console.warn("[carplay] couldn't load the saved track", e);
    return;
  }
  const started = await playSingleFile(file, sourceName);
  if (started && seekToSeconds !== null && seekToSeconds > 0) {
    await TrackPlayer.seekTo(seekToSeconds);
  }
}

/** Rows per Music section; a head unit list is for glancing, not scrolling. */
const MUSIC_SECTION_CAP = 12;
/** How long the Music sections may take to arrive before they are skipped. */
const MUSIC_FETCH_TIMEOUT_MS = 8000;

/**
 * Whether Music is open in this workspace. CarPlay runs outside React, so the
 * workspace row and permission map come from the same React Query cache the
 * phone UI fills (fetched when stale). Fails CLOSED on any error.
 */
async function musicOpenFor(workspaceId: string): Promise<boolean> {
  try {
    const [workspaces, me] = await Promise.all([
      queryClient.fetchQuery({ queryKey: ["workspaces"], queryFn: getWorkspaces, staleTime: 5 * 60_000, retry: 0 }),
      queryClient.fetchQuery({
        queryKey: ["me-permissions", workspaceId],
        queryFn: () => getMyPermissions(workspaceId),
        staleTime: 60_000,
        retry: 0,
      }),
    ]);
    return musicEnabledFor(workspaces.find((w) => w.id === workspaceId), me.permissions);
  } catch {
    return false;
  }
}

/** Plays a playlist or album from its first playable song. A failure is a no-op: no modal while driving. */
async function playMusicList(workspaceId: string, list: MusicList): Promise<void> {
  try {
    const { items } = await listItems(workspaceId, list.id);
    const tracks = items.map((i) => musicItemToTrack(i, list.id));
    const first = tracks.find(isPlayableTrack);
    if (!first) return;
    await playMusicQueue(tracks, first.fileId, list.title);
  } catch (e) {
    console.warn("[carplay] couldn't play the music list", e);
  }
}

export function installCarPlayBrowseScreen(): void {
  if (!isCarPlaySupported()) return;
  const { CarPlay, ListTemplate } = getCarPlayModule();

  // Root template counts as one. Reset on every connect so a reconnect starts
  // from a clean stack rather than inheriting the previous drive's depth.
  let templateDepth = 1;

  // The templates currently on the stack with the rows behind them, root
  // first, so a change in what the phone is playing can redraw the "now
  // playing" indicator on every screen the driver can back into.
  type LiveTemplate = { template: InstanceType<typeof ListTemplate>; sections: Section[] };
  let live: LiveTemplate[] = [];

  /**
   * CPListItem only takes playbackProgress through an update, not at creation
   * (RNCarPlay.m parseListItems ignores it), so the bar is applied in a second
   * step after the template exists.
   */
  function applyProgress(entry: LiveTemplate) {
    entry.sections.forEach((section, sectionIndex) => {
      section.rows.forEach((row, itemIndex) => {
        if (row.playbackProgress === undefined) return;
        entry.template.updateListTemplateItem({
          sectionIndex,
          itemIndex,
          text: row.text,
          playbackProgress: row.playbackProgress,
        });
      });
    });
  }

  function buildList(sections: Section[], title: string): LiveTemplate {
    // The rows are read through `entry` so an in-place section update (the
    // late Music sections) keeps onItemSelect's flattened indices right.
    let entry!: LiveTemplate;
    const template = new ListTemplate({
      title,
      sections: toListSections(sections, currentlyPlayingFileId()),
      // The native side numbers items across all sections, so the index is
      // into the flattened rows.
      onItemSelect: async (e: { index: number }) => {
        // A list built while unlocked can still be on screen after the lock
        // engages; a tap then takes it down instead of browsing or playing.
        if (await isAppLockEngaged()) {
          await buildRoot();
          return;
        }
        await entry.sections.flatMap((x) => x.rows)[e.index]?.onSelect();
      },
      // react-native-carplay installs its own back CPBarButton on every
      // ListTemplate (RNCarPlay.m, `backButtonHidden` unset) and fires this
      // before popping, which is what keeps the depth counter from being a
      // one-way ratchet that would wrongly report "too deep" after the driver
      // backs out of a deep folder. Floored at 1 so the root's (inert) back
      // button can't push it below the root template itself.
      onBackButtonPressed: () => {
        templateDepth = Math.max(1, templateDepth - 1);
        if (live.length > 1) live.pop();
      },
    });
    entry = { template, sections };
    return entry;
  }

  async function pushList(sections: Section[], title: string) {
    templateDepth += 1;
    const entry = buildList(sections, title);
    live.push(entry);
    await CarPlay.pushTemplate(entry.template);
    applyProgress(entry);
  }

  async function setRoot(sections: Section[]): Promise<LiveTemplate> {
    const entry = buildList(sections, "dosya");
    live = [entry];
    await CarPlay.setRootTemplate(entry.template);
    applyProgress(entry);
    return entry;
  }

  /** App lock is on and not open: one inert row, no names (F51). */
  function lockedList(): Section[] {
    return [{ rows: [{ text: t("security.label.unlockDosyaDev"), onSelect: async () => {} }] }];
  }

  function signedOutList(): Section[] {
    return [{ rows: [{ text: t("carplay.action.openDosyaOnYourIPhoneToSignIn"), onSelect: async () => {} }] }];
  }

  /**
   * A 401 that survives apiRequest's own automatic refresh means the refresh
   * token itself is dead (spec Error handling: "Refresh token invalid") —
   * distinct from a network/5xx blip, which is transient and doesn't mean the
   * session is gone. CarPlay can't show a login form either way, but the
   * message should tell the driver which one it is.
   */
  function errorRowText(e: unknown): string {
    if (e instanceof ApiError && e.status === 401) return t("carplay.description.reconnectOnYourIPhoneToKeepBrowsing");
    return t("carplay.error.couldnTLoadYourFilesCheckYourConnection");
  }

  function folderRow(workspaceId: string, folder: FolderItem): RowItem {
    return {
      text: folder.name,
      image: folderIcon,
      showsDisclosureIndicator: true,
      onSelect: async () => pushFolder(workspaceId, folder),
    };
  }

  function fileRow(file: FileItem, queue: FileItem[], sourceName: string, detailText?: string): RowItem {
    return {
      text: file.name,
      detailText,
      image: audioIcon,
      fileId: file.id,
      onSelect: async () => playFolderFile(queue, file.id, sourceName),
    };
  }

  async function pushFolder(workspaceId: string, folder: FolderItem) {
    // The next screen is the deepest one allowed: show everything below this
    // folder flat, since folder rows on it could not be opened.
    if (templateDepth + 1 >= MAX_TEMPLATE_DEPTH) {
      await pushFlattenedFolder(workspaceId, folder);
      return;
    }
    let level: BrowseLevel | { error: unknown };
    try {
      level = await listBrowseLevel(workspaceId, folder.id);
    } catch (e) {
      level = { error: e };
    }
    const rows: RowItem[] = [];
    if ("error" in level) {
      rows.push({ text: errorRowText(level.error), onSelect: async () => {} });
    } else {
      for (const sub of level.folders) rows.push(folderRow(workspaceId, sub));
      for (const file of level.audioFiles) rows.push(fileRow(file, level.audioFiles, folder.name));
    }
    await pushList([{ rows }], folder.name);
  }

  async function pushFlattenedFolder(workspaceId: string, folder: FolderItem) {
    let level: DeepBrowseLevel | { error: unknown };
    try {
      level = await listBrowseLevelDeep(workspaceId, folder.id);
    } catch (e) {
      level = { error: e };
    }
    const rows: RowItem[] = [];
    if ("error" in level) {
      rows.push({ text: errorRowText(level.error), onSelect: async () => {} });
    } else {
      const queue = level.audioFiles.map((a) => a.file);
      for (const { file, path } of level.audioFiles) {
        // The subfolder path stands in for the folder screens the stack has
        // no room for; a direct child needs none.
        rows.push(fileRow(file, queue, folder.name, path || undefined));
      }
      if (level.truncated) {
        rows.push({ text: t("carplay.error.tooManyNestedFoldersBrowseThisOnYourIPhone"), onSelect: async () => {} });
      }
    }
    await pushList([{ rows }], folder.name);
  }

  // True between connect and disconnect, so a language switch while the head
  // unit is showing us rebuilds the root list in the new language.
  let connected = false;

  // Whether the root on the head unit is the locked one, so a lock change
  // rebuilds only when it flips (a rebuild resets the driver's folder stack).
  let shownLocked: boolean | null = null;

  let rootGen = 0;

  /** Never rejects: a closed gate, a failure or a timeout is "no Music sections". */
  async function loadMusicSections(workspaceId: string): Promise<Section[]> {
    const work = (async (): Promise<Section[]> => {
      if (!(await musicOpenFor(workspaceId))) return [];
      const kinds: [MusicKind, string][] = [
        ["playlist", t("carplay.label.playlists")],
        ["album", t("carplay.label.musicAlbums")],
      ];
      const results = await Promise.all(
        kinds.map(([kind]) => listMusic(workspaceId, kind).catch(() => [] as MusicList[])),
      );
      const out: Section[] = [];
      kinds.forEach(([, header], i) => {
        const lists = results[i].slice(0, MUSIC_SECTION_CAP);
        if (lists.length === 0) return;
        out.push({ header, rows: lists.map((list) => ({ text: list.title, onSelect: async () => playMusicList(workspaceId, list) })) });
      });
      return out;
    })().catch(() => [] as Section[]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Section[]>((r) => {
      timer = setTimeout(() => r([]), MUSIC_FETCH_TIMEOUT_MS);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function buildRoot() {
    // Every path invalidates a pending Music update, so one that resolves
    // after a lock, sign-out or rebuild can never touch the newer root.
    const gen = ++rootGen;
    templateDepth = 1;
    const status = await hydrateForCarPlay();
    shownLocked = status === "locked";
    if (status === "locked") {
      await setRoot(lockedList());
      return;
    }
    if (status === "signed-out") {
      await setRoot(signedOutList());
      return;
    }

    const workspaceId = useWorkspaceStore.getState().activeId;
    if (!workspaceId) {
      await setRoot(signedOutList());
      return;
    }

    // Each branch gets its own .catch() so a listBrowseLevel failure can't
    // drag down current/recent (which may have already resolved with real
    // data) via Promise.all's all-or-nothing rejection - see task-5 review
    // finding 1. Note: chaining .catch() onto each branch adds one extra
    // microtask tick before Promise.all can settle vs. a shared try/catch
    // around the whole group (measured empirically) - callers awaiting this
    // in tests need one more tick than before.
    const [current, recent, level]: [
      Awaited<ReturnType<typeof getCurrentPlayback>>,
      Awaited<ReturnType<typeof getRecent>>,
      BrowseLevel | { error: unknown },
    ] = await Promise.all([
      getCurrentPlayback().catch(() => null),
      getRecent(workspaceId).catch(() => []),
      listBrowseLevel(workspaceId, null).catch((e) => ({ error: e }) as const),
    ]);

    const sections: Section[] = [];
    // getCurrentPlayback() is a single device-wide row and is NOT workspace
    // scoped by the query, so it's filtered here - otherwise the active
    // workspace's root would offer a track from a different workspace.
    if (current && current.workspaceId === workspaceId) {
      const progress =
        current.durationSeconds && current.durationSeconds > 0
          ? Math.min(1, Math.max(0, current.positionSeconds / current.durationSeconds))
          : undefined;
      sections.push({
        header: t("carplay.label.continueListening"),
        rows: [
          {
            text: current.title,
            detailText: current.sourceName,
            image: audioIcon,
            fileId: current.fileId,
            playbackProgress: progress,
            onSelect: async () => resumeSavedTrack(current.fileId, current.sourceName, current.positionSeconds),
          },
        ],
      });
    }
    // The track in Continue Listening is also the newest recent; listing it
    // twice on one screen would only cost the driver a row.
    const recentRows: RowItem[] = recent
      .filter((entry) => entry.fileId !== current?.fileId)
      .map((entry) => ({
        text: entry.title,
        detailText: entry.sourceName,
        image: audioIcon,
        fileId: entry.fileId,
        onSelect: async () => resumeSavedTrack(entry.fileId, entry.sourceName, null),
      }));
    if (recentRows.length > 0) sections.push({ header: t("carplay.label.recentlyPlayed"), rows: recentRows });

    const rows: RowItem[] = [];
    if ("error" in level) {
      rows.push({ text: errorRowText(level.error), onSelect: async () => {} });
    } else {
      for (const folder of level.folders) rows.push(folderRow(workspaceId, folder));
      for (const file of level.audioFiles) {
        // "Personal" is wrong for any non-default/team workspace: useWorkspaceStore
        // only exposes activeId here, not a display name, so there's no lookup to
        // resolve the real workspace name at the root level. Fixing this properly
        // needs a workspace-name accessor - out of scope for this task.
        rows.push(fileRow(file, level.audioFiles, t("common.label.personal")));
      }
    }
    const foldersSection: Section = { header: t("carplay.label.yourFolders"), rows };
    const base = [...sections];

    const rootEntry = await setRoot([...base, foldersSection]);

    // Music never delays the root: the gate and both lists are fetched after
    // it is on screen, and the root is rebuilt only if Music turns out open
    // and non-empty (and nothing newer has been built meanwhile).
    // setRoot would replace the whole navigation stack and throw a driver who
    // already browsed into a folder back to the top, so the sections are
    // updated in place on the root template this build created.
    void loadMusicSections(workspaceId).then((music) => {
      if (music.length === 0 || gen !== rootGen || !connected || live[0] !== rootEntry) return;
      try {
        rootEntry.sections = [...base, ...music, foldersSection];
        rootEntry.template.updateSections(toListSections(rootEntry.sections, currentlyPlayingFileId()));
        applyProgress(rootEntry);
      } catch (e) {
        console.warn("[carplay] couldn't add the Music sections", e);
      }
    });
  }

  /**
   * A blank head unit is the worst outcome: nothing to read, nothing to tap.
   * Anything that escapes buildRoot lands on screen as an error row instead,
   * with the message as its subtitle so a report can name the cause. (This is
   * how the react-native-carplay image-resolver crash was found.)
   */
  async function buildRootSafely() {
    try {
      await buildRoot();
    } catch (e) {
      console.error("[carplay] couldn't build the root list", e);
      const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      try {
        await setRoot([{ rows: [{ text: t("carplay.error.couldnTLoadYourFilesCheckYourConnection"), detailText: detail, onSelect: async () => {} }] }]);
      } catch (e2) {
        console.error("[carplay] couldn't even show the error row", e2);
      }
    }
  }

  CarPlay.registerOnConnect(async () => {
    connected = true;
    await buildRootSafely();
  });

  CarPlay.registerOnDisconnect(() => {
    // Templates are cheap to rebuild on the next connect, and
    // react-native-carplay has no per-template dispose() to call anyway.
    connected = false;
    live = [];
  });

  onAppLockSessionChange(() => {
    if (!connected) return;
    void isAppLockEngaged()
      .then((locked) => (locked !== shownLocked ? buildRoot() : undefined))
      .catch((e) => console.warn("[carplay] couldn't rebuild after an App lock change", e));
  });

  onLocaleChange(() => {
    if (connected) void buildRoot().catch((e) => console.warn("[carplay] couldn't rebuild after a language change", e));
  });

  // Keep the "now playing" indicator honest: when the phone's player moves to
  // another track, pauses or stops, redraw the rows on every live screen.
  // updateSections recreates the native items, so the progress bar is applied
  // again afterwards.
  let lastPlayingFileId = currentlyPlayingFileId();
  usePlayerStore.subscribe(() => {
    const now = currentlyPlayingFileId();
    if (now === lastPlayingFileId) return;
    lastPlayingFileId = now;
    if (!connected) return;
    for (const entry of live) {
      entry.template.updateSections(toListSections(entry.sections, now));
      applyProgress(entry);
    }
  });
}
