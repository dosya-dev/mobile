import { Platform } from "react-native";
Platform.OS = "ios";

import { installCarPlayNowPlaying, PLAYBACK_RATES, __resetNowPlayingForTests } from "./nowPlayingScreen";
import * as carplay from "react-native-carplay";
import TrackPlayer, { Event } from "react-native-track-player";
import { usePlayerStore } from "@/player/playerStore";
import * as controller from "@/player/controller";

// __emit/__reset aren't in the real package's types (only the manual mock at
// __mocks__/react-native-track-player.js has them) - jest.requireMock() gets
// a typed-as-any handle on the same mock instance the plain import above
// already resolves to. Same pattern as src/player/service.test.ts.
jest.mock("react-native-track-player");
jest.mock("@/player/controller");
const { __emit, __reset } = jest.requireMock("react-native-track-player");

const mockedCarplay = carplay as unknown as { CarPlay: any; __reset: Function; __stack: Function; __selectItem: Function };

const track = (fileId: string, title: string) => ({ fileId, title, artist: "Podcasts", extension: "mp3", sizeBytes: 1, modifiedAt: 0 });

describe("installCarPlayNowPlaying", () => {
  beforeEach(() => {
    mockedCarplay.__reset();
    __reset();
    jest.clearAllMocks();
    usePlayerStore.setState({ playing: true, index: 1, queue: [track("a", "One"), track("b", "Two"), track("c", "Three")] });
    __resetNowPlayingForTests();
    installCarPlayNowPlaying();
  });

  async function nowPlayingTemplate() {
    __emit(Event.PlaybackState, { state: "playing" });
    await Promise.resolve();
    return mockedCarplay.CarPlay.pushTemplate.mock.calls[0][0];
  }

  it("offers rate, 15 s back, 30 s forward, shuffle and repeat buttons", async () => {
    const template = await nowPlayingTemplate();
    expect(template.config.buttons.map((b: any) => [b.id, b.type])).toEqual([
      ["rate", "playback"], ["back", "image"], ["forward", "image"], ["shuffle", "shuffle"], ["repeat", "repeat"],
    ]);
    expect(template.config.buttons[1].image).toBeDefined();
    expect(template.config.buttons[2].image).toBeDefined();
  });

  it("the skips seek by 15 s back and 30 s forward without touching remote commands", async () => {
    const template = await nowPlayingTemplate();
    template.config.onButtonPressed({ id: "back", templateId: template.id });
    template.config.onButtonPressed({ id: "forward", templateId: template.id });
    await Promise.resolve();
    expect(TrackPlayer.seekBy).toHaveBeenCalledWith(-15);
    expect(TrackPlayer.seekBy).toHaveBeenCalledWith(30);
  });

  it("the rate button cycles through the speeds and back to normal", async () => {
    const template = await nowPlayingTemplate();
    for (let i = 0; i < PLAYBACK_RATES.length; i++) template.config.onButtonPressed({ id: "rate", templateId: template.id });
    await Promise.resolve();
    expect((TrackPlayer.setRate as jest.Mock).mock.calls.map((c) => c[0])).toEqual([1.25, 1.5, 2, 0.75, 1]);
  });

  it("shuffle and repeat go to the player's own controls", async () => {
    const template = await nowPlayingTemplate();
    template.config.onButtonPressed({ id: "shuffle", templateId: template.id });
    template.config.onButtonPressed({ id: "repeat", templateId: template.id });
    await Promise.resolve();
    expect(controller.toggleShuffle).toHaveBeenCalled();
    expect(controller.cycleRepeat).toHaveBeenCalled();
  });

  it("enables CarPlay's now-playing observer once, at install time", () => {
    expect(mockedCarplay.CarPlay.enableNowPlaying).toHaveBeenCalledWith(true);
  });

  it("pushes the Now Playing template when playback starts", async () => {
    __emit(Event.PlaybackState, { state: "playing" });
    await Promise.resolve();
    expect(mockedCarplay.CarPlay.pushTemplate).toHaveBeenCalled();
    const template = mockedCarplay.CarPlay.pushTemplate.mock.calls[0][0];
    expect(template.config).toMatchObject({ upNextButtonEnabled: true, upNextButtonTitle: "Up Next" });
  });

  it("answers the Up Next button with the player's queue, current track marked", async () => {
    __emit(Event.PlaybackState, { state: "playing" });
    await Promise.resolve();
    const template = mockedCarplay.CarPlay.pushTemplate.mock.calls[0][0];
    template.config.onUpNextButtonPressed();
    await Promise.resolve();
    const list = mockedCarplay.CarPlay.pushTemplate.mock.calls[1][0];
    expect(list.config.title).toBe("Up Next");
    const items = list.config.sections[0].items;
    expect(items.map((i: any) => [i.text, i.detailText, i.isPlaying])).toEqual([
      ["One", "Podcasts", false],
      ["Two", "Podcasts", true],
      ["Three", "Podcasts", false],
    ]);
  });

  it("a tap in Up Next jumps the player there and moves the mark", async () => {
    __emit(Event.PlaybackState, { state: "playing" });
    await Promise.resolve();
    mockedCarplay.CarPlay.pushTemplate.mock.calls[0][0].config.onUpNextButtonPressed();
    await Promise.resolve();
    const list = mockedCarplay.CarPlay.pushTemplate.mock.calls[1][0];
    (controller.jumpTo as jest.Mock).mockImplementation(async (i: number) => usePlayerStore.setState({ index: i }));
    await mockedCarplay.__selectItem(list, 2);
    expect(controller.jumpTo).toHaveBeenCalledWith(2);
    expect(list.config.sections[0].items.map((i: any) => i.isPlaying)).toEqual([false, false, true]);
  });
});
