import TrackPlayer, { Event, State } from "react-native-track-player";
import type { ImageSourcePropType } from "react-native";
import { t } from "@/lib/i18n";
import { isCarPlaySupported, getCarPlayModule } from "./carplayNative";
import { usePlayerStore } from "@/player/playerStore";
import { cycleRepeat, jumpTo, toggleShuffle } from "@/player/controller";

const audioIcon = require("../../assets/carplay/audio.png") as ImageSourcePropType;
const skipBackIcon = require("../../assets/carplay/skip-back-15.png") as ImageSourcePropType;
const skipForwardIcon = require("../../assets/carplay/skip-forward-30.png") as ImageSourcePropType;

/** Spoken audio is skipped in small steps; the car's own podcast apps use these. */
export const SKIP_BACK_SECONDS = 15;
export const SKIP_FORWARD_SECONDS = 30;
/** The playback-rate button cycles through these, starting at normal speed. */
export const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75] as const;

let pushed = false;
let rateIndex = 0;

/** Test seam. */
export function __resetNowPlayingForTests(): void {
  pushed = false;
  rateIndex = 0;
}

/**
 * NowPlayingTemplate wraps CarPlay's shared native Now Playing screen — it
 * carries no track metadata itself. Title/artist/artwork/progress/transport
 * come entirely from MPNowPlayingInfoCenter/MPRemoteCommandCenter, which RNTP
 * already populates (src/player/metadata/triggers.ts) for the lock screen.
 * This installer constructs the template once, pushes it when something
 * starts playing, answers its Up Next button with the player's queue, and
 * adds the buttons the system screen allows: playback rate, 15 s back, 30 s
 * forward, shuffle and repeat. The skips are the template's own image
 * buttons, not remote commands, so the phone's lock screen keeps its
 * previous/next controls.
 */
export function installCarPlayNowPlaying(): void {
  if (!isCarPlaySupported()) return;
  const { CarPlay, NowPlayingTemplate, ListTemplate } = getCarPlayModule();

  const template = new NowPlayingTemplate({
    upNextButtonEnabled: true,
    upNextButtonTitle: t("carplay.label.upNext"),
    albumArtistButtonEnabled: false,
    buttons: [
      { id: "rate", type: "playback" },
      { id: "back", type: "image", image: skipBackIcon },
      { id: "forward", type: "image", image: skipForwardIcon },
      { id: "shuffle", type: "shuffle" },
      { id: "repeat", type: "repeat" },
    ],
    onUpNextButtonPressed: () => void pushUpNext(),
    onButtonPressed: ({ id }) => void onButton(id),
  });
  CarPlay.enableNowPlaying(true);

  async function onButton(id: string) {
    try {
      switch (id) {
        case "rate":
          rateIndex = (rateIndex + 1) % PLAYBACK_RATES.length;
          await TrackPlayer.setRate(PLAYBACK_RATES[rateIndex]);
          return;
        case "back":
          await TrackPlayer.seekBy(-SKIP_BACK_SECONDS);
          return;
        case "forward":
          await TrackPlayer.seekBy(SKIP_FORWARD_SECONDS);
          return;
        case "shuffle":
          await toggleShuffle();
          return;
        case "repeat":
          await cycleRepeat();
          return;
      }
    } catch (e) {
      // No modal while driving: a control that fails just does nothing.
      console.warn("[carplay] now playing button failed", id, e);
    }
  }

  const queueItems = (index: number) =>
    usePlayerStore.getState().queue.map((track, i) => ({
      text: track.title,
      detailText: track.artist,
      image: audioIcon,
      isPlaying: i === index,
    }));

  /**
   * The queue the phone's player holds, the current track marked. A tap jumps
   * the player to that track; the list stays up so the driver can keep
   * picking. It is the fifth and last template the stack has room for (see
   * MAX_TEMPLATE_DEPTH in browseScreen.ts), so it is never pushed twice.
   */
  async function pushUpNext() {
    const list = new ListTemplate({
      title: t("carplay.label.upNext"),
      sections: [{ items: queueItems(usePlayerStore.getState().index) }],
      onItemSelect: async (e: { index: number }) => {
        await jumpTo(e.index);
        list.updateSections([{ items: queueItems(usePlayerStore.getState().index) }]);
      },
    });
    await CarPlay.pushTemplate(list);
  }

  TrackPlayer.addEventListener(Event.PlaybackState, (e) => {
    const playing = e.state === State.Playing || e.state === State.Buffering;
    if (playing && !pushed) {
      pushed = true;
      void CarPlay.pushTemplate(template);
    } else if (!playing) {
      pushed = false;
    }
  });
}
