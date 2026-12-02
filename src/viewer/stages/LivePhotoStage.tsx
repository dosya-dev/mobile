import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { VideoView } from "expo-video";
import { useAsyncVideoPlayer } from "../useAsyncVideoPlayer";
import { useT } from "@/lib/i18n";
import { ImageStage } from "./ImageStage";
import type { StagePalette } from "../stageTheme";

/**
 * A Live Photo: the still, and its twin video played over it while the user
 * presses and holds (400 ms, as in Photos). The badge is a plain tap target
 * for one play-through. The video view mounts only while playing, so an idle
 * page costs nothing more than an image page, and the still never waits on
 * the video.
 */
/**
 * The motion half, mounted only once the photo has been asked to play.
 *
 * The player used to be created with the still: every Live Photo swiped past
 * opened a video decoder and began buffering its motion file, played or not.
 * That was the download, the memory and the battery of a video per photo for
 * something most photos never use. Now there is no player until the first
 * play, and it goes away with the page. The motion file is handed over off the
 * main thread (useAsyncVideoPlayer); play() asked for before it arrives holds
 * and starts when it does.
 */
function LiveMotion(props: { uri: string; headers?: Record<string, string>; playing: boolean; onEnded: () => void }) {
  const player = useAsyncVideoPlayer({ uri: props.uri, headers: props.headers }, (p) => {
    p.muted = true;
    p.loop = false;
  });

  useEffect(() => {
    const sub = player.addListener("playToEnd", props.onEnded);
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player]);

  useEffect(() => {
    if (props.playing) {
      player.currentTime = 0;
      player.play();
    } else {
      player.pause();
    }
  }, [player, props.playing]);

  // The motion file arrives after the first play() was asked for. A player
  // with nothing loaded may drop that request, so it is asked again once the
  // file is ready.
  const playing = useRef(props.playing);
  playing.current = props.playing;
  useEffect(() => {
    const sub = player.addListener("statusChange", (e: { status?: string }) => {
      if (e?.status === "readyToPlay" && playing.current) player.play();
    });
    return () => sub.remove();
  }, [player]);

  if (!props.playing) return null;
  return (
    <View className="absolute inset-0" pointerEvents="none">
      <VideoView testID="live-video" player={player} style={{ width: "100%", height: "100%" }} contentFit="contain" nativeControls={false} />
    </View>
  );
}

export function LivePhotoStage(props: {
  uri: string;
  headers?: Record<string, string>;
  placeholder?: { uri: string; headers?: Record<string, string> } | null;
  cachePolicy?: "memory-disk" | "memory";
  palette: StagePalette;
  onDimensions?: (label: string) => void;
  onFailed?: () => void;
  twinUri: string;
  twinHeaders?: Record<string, string>;
}) {
  const t = useT();
  const [playing, setPlaying] = useState(false);
  // False until the first play: no player, no decoder, no download before then.
  const [armed, setArmed] = useState(false);

  // A page can be handed a different twin; nothing of the old one carries over.
  useEffect(() => {
    setPlaying(false);
    setArmed(false);
  }, [props.twinUri]);

  const play = () => { setArmed(true); setPlaying(true); };
  const stop = () => setPlaying(false);

  return (
    <Pressable testID="live-stage" className="flex-1" onLongPress={play} delayLongPress={400} onPressOut={stop}>
      <ImageStage {...props} />
      {armed ? (
        <LiveMotion key={props.twinUri} uri={props.twinUri} headers={props.twinHeaders} playing={playing} onEnded={stop} />
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("common.accessibility.playLivePhoto")}
        onPress={play}
        className={`absolute start-3 top-3 flex-row items-center gap-1 rounded-full px-2 py-1 ${playing ? "bg-brand" : "bg-black/50"}`}
      >
        <View className={`h-2.5 w-2.5 rounded-full border ${playing ? "border-brand-foreground" : "border-white"}`} />
        <Text className={`font-mono text-[9px] font-bold uppercase tracking-widest ${playing ? "text-brand-foreground" : "text-white"}`}>{t("files.label.live")}</Text>
      </Pressable>
    </Pressable>
  );
}
