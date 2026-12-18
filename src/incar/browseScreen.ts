import TrackPlayer from "react-native-track-player";
import type { ImageSourcePropType } from "react-native";
import { onLocaleChange, t } from "@/lib/i18n";
import { isCarPlaySupported, getCarPlayModule } from "./carplayNative";
import { hydrateForCarPlay } from "./bootstrap";
import { CAR_PLAYABLE, listBrowseLevel, listBrowseLevelDeep } from "./browse";
import type { BrowseLevel, DeepBrowseLevel } from "./browse";
import { getCurrentPlayback, getRecent } from "./recents";
import type { CurrentPlayback, RecentEntry } from "./recents";
import { coverFileUri } from "./artwork";
import { BrowseTimeoutError, withTimeout } from "./timeout";
import { playFileQueue, playMusicQueue, playSingleFile } from "@/player/controller";
import { queryClient } from "@/lib/queryClient";
import { getWorkspaces } from "@/files/api";
import { getMyPermissions } from "@/workspace/api";
import { listMusic, listItems } from "@/music/api";
import type { MusicKind, MusicList } from "@/music/api";
import { isPlayableTrack, musicItemToTrack } from "@/music/tracks";
import { musicEnabledFor } from "@/music/useMusicEnabled";
import { songsAndDuration } from "@/music/components/format";
import { usePlayerStore } from "@/player/playerStore";
import { getFile } from "@/files/api";
import { ApiError } from "@/api";
import { isAppLockEngaged, onAppLockSessionChange } from "@/auth/appLockSession";
import type { FileItem, FolderItem } from "@/files/types";

// TODO(android-auto follow-up spec): the active workspace should come from a
// shared incar-scope accessor once Android Auto reuses this module; for v1
// CarPlay reads it directly off the same store the phone UI uses.
import { useWorkspaceStore } from "@/files/workspaceStore";

// Row thumbnails: a rounded dark square with a line glyph. CPListItem scales
// them to its own maximumImageSize, so one 40 pt source at 1x/2x/3x is enough.
const folderIcon = require("../../assets/carplay/folder.png") as ImageSourcePropType;
const audioIcon = require("../../assets/carplay/audio.png") as ImageSourcePropType;

interface RowItem {
  text: string;
  detailText?: string;
  image?: ImageSourcePropType;
  /** A `file://` cover fetched by ./artwork; wins over `image` when set. */
  imgUrl?: string;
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

/** What a list shows when it has no rows at all (CarPlay's own empty view). */
interface EmptyView {
  title: string;
  subtitle: string;
}

/** The tab a root-level list sits in. SF Symbol names are what CPTabBarTemplate takes. */
interface Tab {
  title: string;
  icon: string;
}

/**
 * Apple caps a non-navigation app's CarPlay template stack at 5, and
 * `CarPlay.pushTemplate` is a void bridge call - a push past the cap fails
 * natively with nothing observable from JS, so tapping a too-deep folder would
 * simply do nothing at all for the driver. Browsing is therefore capped at 3
 * templates (the tab-bar root + 2 pushed levels). The deepest level shows the
 * whole subtree below it as one flat list rather than folder rows that could
 * not be opened, and the "All audio" row on every level reaches the same flat
 * list in one tap. The two remaining slots are the Now Playing screen and its
 * Up Next list.
 */
const MAX_TEMPLATE_DEPTH = 3;

/** How long any listing may keep the car screen waiting before it gives up. */
export const BROWSE_TIMEOUT_MS = 15_000;

function toListItem(row: RowItem, playingFileId: string | null) {
  return {
    text: row.text,
    detailText: row.detailText,
    image: row.image,
    imgUrl: row.imgUrl,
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

async function playFolderFile(
  files: FileItem[],
  startFileId: string,
  sourceName: string,
  artistFor?: (f: FileItem) => string,
): Promise<void> {
  await playFileQueue(files, startFileId, sourceName, artistFor ? { ...CAR_PLAYABLE, artistFor } : CAR_PLAYABLE);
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
  const started = await playSingleFile(file, sourceName, CAR_PLAYABLE);
  if (started && seekToSeconds !== null && seekToSeconds > 0) {
    await TrackPlayer.seekTo(seekToSeconds);
  }
}

/** Rows per Music section; a head unit list is for glancing, not scrolling. */
const MUSIC_SECTION_CAP = 12;
/** How long the Music tab may take to arrive before it is skipped. */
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

/** "12 songs · 45 min" when the list row carries its numbers (the API always does; tests may not). */
function musicDetail(list: MusicList): string | undefined {
  if (typeof list.song_count !== "number" || typeof list.duration_ms !== "number") return undefined;
  return songsAndDuration(t, list.song_count, list.duration_ms);
}

export function installCarPlayBrowseScreen(): void {
  if (!isCarPlaySupported()) return;
  const { CarPlay, ListTemplate, TabBarTemplate } = getCarPlayModule();
  type NativeSections = NonNullable<ConstructorParameters<typeof ListTemplate>[0]["sections"]>;

  // Root template counts as one. Reset on every connect so a reconnect starts
  // from a clean stack rather than inheriting the previous drive's depth.
  let templateDepth = 1;

  // The lists currently reachable, with the rows behind them, so a change in
  // what the phone is playing can redraw the "now playing" indicator on every
  // screen the driver can get back to: the root's tab lists, then whatever
  // the driver pushed on top, in order.
  type LiveTemplate = { template: InstanceType<typeof ListTemplate>; sections: Section[] };
  let tabs: LiveTemplate[] = [];
  let pushed: LiveTemplate[] = [];
  const allLive = () => [...tabs, ...pushed];
  // The tab bar on screen, so a late Music tab is only added to the root it
  // was fetched for.
  let tabBar: InstanceType<typeof TabBarTemplate> | null = null;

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

  /** Redraws a live list from its rows (after a retry, or a player change). */
  function redraw(entry: LiveTemplate) {
    entry.template.updateSections(toListSections(entry.sections, currentlyPlayingFileId()) as NativeSections);
    applyProgress(entry);
  }

  function buildList(sections: Section[], title: string, opts: { tab?: Tab; empty?: EmptyView } = {}): LiveTemplate {
    // The rows are read through `entry` so an in-place section update (a retry,
    // the late Music tab) keeps onItemSelect's flattened indices right.
    let entry!: LiveTemplate;
    const template = new ListTemplate({
      title,
      tabTitle: opts.tab?.title,
      tabSystemImageName: opts.tab?.icon,
      emptyViewTitleVariants: opts.empty ? [opts.empty.title] : undefined,
      emptyViewSubtitleVariants: opts.empty ? [opts.empty.subtitle] : undefined,
      sections: toListSections(sections, currentlyPlayingFileId()) as NativeSections,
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
        pushed.pop();
      },
    });
    entry = { template, sections };
    return entry;
  }

  async function pushList(entry: LiveTemplate) {
    templateDepth += 1;
    pushed.push(entry);
    await CarPlay.pushTemplate(entry.template);
    applyProgress(entry);
  }

  /** One plain list as the root: the locked, signed-out and failed states. */
  async function setRoot(sections: Section[]): Promise<LiveTemplate> {
    const entry = buildList(sections, "dosya");
    tabs = [entry];
    pushed = [];
    tabBar = null;
    await CarPlay.setRootTemplate(entry.template);
    applyProgress(entry);
    return entry;
  }

  /** The signed-in root: a tab bar whose tabs are the lists given, Library first. */
  async function setTabRoot(lists: LiveTemplate[]): Promise<InstanceType<typeof TabBarTemplate>> {
    const bar = new TabBarTemplate({ templates: lists.map((l) => l.template), onTemplateSelect: () => {} });
    tabs = lists;
    pushed = [];
    tabBar = bar;
    await CarPlay.setRootTemplate(bar);
    lists.forEach(applyProgress);
    return bar;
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
    if (e instanceof BrowseTimeoutError) return t("carplay.error.dosyaDidnTAnswerInTime");
    return t("carplay.error.couldnTLoadYourFilesCheckYourConnection");
  }

  /** The one row a failed listing shows; a tap runs the listing again. */
  function errorRow(e: unknown, retry: () => Promise<void>): RowItem {
    return {
      text: errorRowText(e),
      detailText: t("carplay.action.tapToTryAgain"),
      onSelect: async () => {
        try {
          await retry();
        } catch (e2) {
          console.warn("[carplay] retry failed", e2);
        }
      },
    };
  }

  function noAudioHere(): EmptyView {
    return {
      title: t("carplay.label.noAudioHere"),
      subtitle: t("carplay.description.addMusicOrRecordingsOnYourPhoneToHearThemHere"),
    };
  }

  function folderRow(workspaceId: string, folder: FolderItem): RowItem {
    return {
      text: folder.name,
      detailText: typeof folder.file_count === "number" ? t("common.label.item", { count: folder.file_count }) : undefined,
      image: folderIcon,
      showsDisclosureIndicator: true,
      onSelect: async () => pushFolder(workspaceId, folder),
    };
  }

  function fileRow(
    file: FileItem,
    queue: FileItem[],
    sourceName: string,
    detailText?: string,
    artistFor?: (f: FileItem) => string,
  ): RowItem {
    return {
      text: file.name,
      detailText,
      image: audioIcon,
      fileId: file.id,
      onSelect: async () => playFolderFile(queue, file.id, sourceName, artistFor),
    };
  }

  /**
   * One tap to every audio file below this level, so a driver never has to
   * walk a folder tree (Mobile Backup / iPhone 17 / Camera Roll ...) to reach
   * a track. Only offered where there are subfolders to walk; a folder without
   * any already lists everything it holds.
   */
  function allAudioRow(workspaceId: string, folderId: string | null, title: string): RowItem {
    return {
      text: t("carplay.action.allAudio"),
      image: audioIcon,
      showsDisclosureIndicator: true,
      onSelect: async () => pushFlattened(workspaceId, folderId, title),
    };
  }

  /** The rows of one folder level: All audio, subfolders, then the audio files. */
  function levelRows(workspaceId: string, folderId: string | null, title: string, level: BrowseLevel): RowItem[] {
    const rows: RowItem[] = [];
    if (level.folders.length > 0) rows.push(allAudioRow(workspaceId, folderId, title));
    for (const sub of level.folders) rows.push(folderRow(workspaceId, sub));
    for (const file of level.audioFiles) rows.push(fileRow(file, level.audioFiles, title));
    return rows;
  }

  async function folderSections(workspaceId: string, folder: FolderItem, retry: () => Promise<void>): Promise<Section[]> {
    let level: BrowseLevel;
    try {
      level = await withTimeout(listBrowseLevel(workspaceId, folder.id), BROWSE_TIMEOUT_MS);
    } catch (e) {
      return [{ rows: [errorRow(e, retry)] }];
    }
    const rows = levelRows(workspaceId, folder.id, folder.name, level);
    // No rows at all means the native empty view ("No audio here").
    return rows.length > 0 ? [{ rows }] : [];
  }

  async function pushFolder(workspaceId: string, folder: FolderItem) {
    // The next screen is the deepest one allowed: show everything below this
    // folder flat, since folder rows on it could not be opened.
    if (templateDepth + 1 >= MAX_TEMPLATE_DEPTH) {
      await pushFlattened(workspaceId, folder.id, folder.name);
      return;
    }
    let entry!: LiveTemplate;
    const reload = async () => {
      entry.sections = await folderSections(workspaceId, folder, reload);
      redraw(entry);
    };
    const sections = await folderSections(workspaceId, folder, reload);
    entry = buildList(sections, folder.name, { empty: noAudioHere() });
    await pushList(entry);
  }

  async function flattenedSections(
    workspaceId: string,
    folderId: string | null,
    title: string,
    retry: () => Promise<void>,
  ): Promise<Section[]> {
    let level: DeepBrowseLevel;
    try {
      level = await withTimeout(listBrowseLevelDeep(workspaceId, folderId), BROWSE_TIMEOUT_MS);
    } catch (e) {
      return [{ rows: [errorRow(e, retry)] }];
    }
    const rows: RowItem[] = [];
    const queue = level.audioFiles.map((a) => a.file);
    // Now Playing's subtitle names the subfolder the track came from, not the
    // folder the flat list was opened on, so a driver knows which recording
    // is on. A direct child keeps the folder's own name.
    const pathOf = new Map(level.audioFiles.map((a) => [a.file.id, a.path ? `${title} / ${a.path}` : title]));
    const artistFor = (f: FileItem) => pathOf.get(f.id) ?? title;
    for (const { file, path } of level.audioFiles) {
      // The subfolder path stands in for the folder screens the stack has
      // no room for; a direct child needs none.
      rows.push(fileRow(file, queue, title, path || undefined, artistFor));
    }
    if (level.truncated) {
      rows.push({ text: t("carplay.error.tooManyNestedFoldersBrowseThisOnYourIPhone"), onSelect: async () => {} });
    }
    return rows.length > 0 ? [{ rows }] : [];
  }

  /** Every audio file below a folder (or the workspace root) as one flat list. */
  async function pushFlattened(workspaceId: string, folderId: string | null, title: string) {
    let entry!: LiveTemplate;
    const reload = async () => {
      entry.sections = await flattenedSections(workspaceId, folderId, title, reload);
      redraw(entry);
    };
    const sections = await flattenedSections(workspaceId, folderId, title, reload);
    entry = buildList(sections, title, { empty: noAudioHere() });
    await pushList(entry);
  }

  // True between connect and disconnect, so a language switch while the head
  // unit is showing us rebuilds the root list in the new language.
  let connected = false;

  // Whether the root on the head unit is the locked one, so a lock change
  // rebuilds only when it flips (a rebuild resets the driver's folder stack).
  let shownLocked: boolean | null = null;

  let rootGen = 0;

  /** Never rejects: a closed gate, a failure or a timeout is "no Music tab". */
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
      for (const [i, [, header]] of kinds.entries()) {
        const lists = results[i].slice(0, MUSIC_SECTION_CAP);
        if (lists.length === 0) continue;
        const covers = await Promise.all(lists.map((list) => coverFileUri(list.cover_file_id ?? list.cover_file_ids?.[0])));
        out.push({
          header,
          rows: lists.map((list, j) => ({
            text: list.title,
            detailText: musicDetail(list),
            imgUrl: covers[j] ?? undefined,
            onSelect: async () => playMusicList(workspaceId, list),
          })),
        });
      }
      return out;
    })().catch(() => [] as Section[]);
    return withTimeout(work, MUSIC_FETCH_TIMEOUT_MS).catch(() => [] as Section[]);
  }

  function continueListeningRow(current: CurrentPlayback): RowItem {
    const progress =
      current.durationSeconds && current.durationSeconds > 0
        ? Math.min(1, Math.max(0, current.positionSeconds / current.durationSeconds))
        : undefined;
    return {
      text: current.title,
      detailText: current.sourceName,
      image: audioIcon,
      fileId: current.fileId,
      playbackProgress: progress,
      onSelect: async () => resumeSavedTrack(current.fileId, current.sourceName, current.positionSeconds),
    };
  }

  function recentRow(entry: RecentEntry): RowItem {
    return {
      text: entry.title,
      detailText: entry.sourceName,
      image: audioIcon,
      fileId: entry.fileId,
      onSelect: async () => resumeSavedTrack(entry.fileId, entry.sourceName, null),
    };
  }

  /** The Library tab: the track to resume, then the workspace's folders and root-level audio. */
  function librarySections(
    workspaceId: string,
    current: CurrentPlayback | null,
    level: BrowseLevel | { error: unknown },
  ): Section[] {
    const sections: Section[] = [];
    if (current) sections.push({ header: t("carplay.label.continueListening"), rows: [continueListeningRow(current)] });
    const rows =
      "error" in level
        ? [errorRow(level.error, buildRoot)]
        : // "Personal" is wrong for any non-default/team workspace: useWorkspaceStore
          // only exposes activeId here, not a display name, so there's no lookup to
          // resolve the real workspace name at the root level. Fixing this properly
          // needs a workspace-name accessor - out of scope for this task.
          levelRows(workspaceId, null, t("common.label.personal"), level);
    // No rows at all means the native empty view, which says more than a bare header would.
    if (rows.length > 0) sections.push({ header: t("carplay.label.yourFolders"), rows });
    return sections;
  }

  /** The Recent tab: the track to resume first, then what was played before it. */
  function recentSections(current: CurrentPlayback | null, recent: RecentEntry[]): Section[] {
    const rows: RowItem[] = [];
    if (current) rows.push(continueListeningRow(current));
    // The track in Continue Listening is also the newest recent; listing it
    // twice on one screen would only cost the driver a row.
    for (const entry of recent) if (entry.fileId !== current?.fileId) rows.push(recentRow(entry));
    return rows.length > 0 ? [{ header: t("carplay.label.recentlyPlayed"), rows }] : [];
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
      withTimeout(listBrowseLevel(workspaceId, null), BROWSE_TIMEOUT_MS).catch((e) => ({ error: e }) as const),
    ]);

    // getCurrentPlayback() is a single device-wide row and is NOT workspace
    // scoped by the query, so it's filtered here - otherwise the active
    // workspace's root would offer a track from a different workspace.
    const mine = current && current.workspaceId === workspaceId ? current : null;

    const library = buildList(librarySections(workspaceId, mine, level), t("carplay.label.library"), {
      tab: { title: t("carplay.label.library"), icon: "folder" },
      empty: noAudioHere(),
    });
    const recentList = buildList(recentSections(mine, recent), t("carplay.label.recent"), {
      tab: { title: t("carplay.label.recent"), icon: "clock" },
      empty: {
        title: t("carplay.label.nothingPlayedYet"),
        subtitle: t("carplay.description.whatYouPlayInTheCarShowsUpHere"),
      },
    });
    const bar = await setTabRoot([library, recentList]);

    // Music never delays the root: the gate and both lists are fetched after
    // it is on screen, and the Music tab is slotted in between Library and
    // Recent only if Music turns out open and non-empty (and nothing newer
    // has been built meanwhile). The tab bar is updated in place, so a driver
    // who already browsed into a folder is not thrown back to the top.
    void loadMusicSections(workspaceId).then((music) => {
      if (music.length === 0 || gen !== rootGen || !connected || tabBar !== bar) return;
      try {
        const musicList = buildList(music, t("music.label.music"), {
          tab: { title: t("music.label.music"), icon: "music.note.list" },
        });
        tabs = [library, musicList, recentList];
        bar.updateTemplates({ templates: tabs.map((l) => l.template), onTemplateSelect: () => {} });
      } catch (e) {
        console.warn("[carplay] couldn't add the Music tab", e);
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
        await setRoot([{ rows: [{ text: t("carplay.error.couldnTLoadYourFilesCheckYourConnection"), detailText: detail, onSelect: buildRootSafely }] }]);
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
    tabs = [];
    pushed = [];
    tabBar = null;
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
    for (const entry of allLive()) redraw(entry);
  });
}
