import { memo, useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Image as ExpoImage } from "expo-image";
import Svg, { Circle } from "react-native-svg";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { useColorTheme } from "@/theme/useColorTheme";
import type { RingFile, RingFilesMode } from "./ringFileSource";

/**
 * The user's own files, moving around the backup ring. The motion is the
 * message: files that circle and get ticked are being CHECKED, files that fly
 * into the ring are being BACKED UP, files that stand still are WAITING.
 * Before this the ring pulsed the same way for a check that found nothing as
 * for a real upload, and users could not tell which one they were looking at.
 *
 * Everything here is mounted only while its mode is live, so an idle screen
 * carries no animated views at all.
 */
export const TILE = 36;
const TICK = 16;
/** How long a check runs before its files appear: one that finds nothing is over by then. */
export const CHECK_APPEAR_DELAY_MS = 600;
const ORBIT_MS = 26_000;
const SWEEP_MS = 4_200;
/** Places on the orbit; each shows one file at a time. */
const ORBIT_SLOTS = 6;
/** One file's time on the orbit before it is ticked... */
const CHECK_LOOK_MS = 900;
/** ...and how long it stays ticked before the next file takes its place. */
const CHECK_HOLD_MS = 1_100;
const CHECK_TURN_MS = 300 + CHECK_LOOK_MS + 260 + CHECK_HOLD_MS + 300;
/** One file's trip into the ring, and how often a new one sets off. */
const FLY_MS = 2_400;
const FLY_STAGGER_MS = 700;
const FLIGHTS_LIVE = Math.ceil(FLY_MS / FLY_STAGGER_MS) + 1;
/** Share of the trip spent reaching the ring, then crossing into it. */
const FLY_APPROACH = 0.72;
const FLY_ENTER = 0.16;
/** How far inside the ring's middle a file shrinks away: short of the core. */
const RING_ENTRY_DEPTH = 12;
const FLASH = 14;
/** Successive trips come from sides ~137.5 degrees apart, so they never bunch up. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const WAIT_AT: ReadonlyArray<readonly [number, number]> = [
  [-1, 0],
  [1, 0],
  [0, -1],
];

const FileTile = memo(function FileTile({ file, size }: { file: RingFile; size: number }) {
  const { tokens } = useColorTheme();
  const [failed, setFailed] = useState(false);
  const radius = Math.round(size * 0.26);
  const picture = (file.kind === "photo" || file.kind === "video") && file.uri && !failed;
  if (file.kind === "pdf") {
    return (
      <View testID="ring-file-pdf" style={{ width: size, height: size, borderRadius: radius, overflow: "hidden", backgroundColor: "#f4efe9", justifyContent: "flex-end" }}>
        <View style={{ height: Math.round(size * 0.38), backgroundColor: "#b3372f", alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: "#ffffff", fontSize: Math.max(8, Math.round(size * 0.22)), fontWeight: "700", letterSpacing: 0.5 }}>PDF</Text>
        </View>
      </View>
    );
  }
  return (
    <View
      testID={`ring-file-${file.kind}`}
      style={{ width: size, height: size, borderRadius: radius, overflow: "hidden", backgroundColor: tokens.muted, alignItems: "center", justifyContent: "center" }}
    >
      {picture ? (
        <ExpoImage
          source={{ uri: file.uri as string }}
          style={{ width: size, height: size }}
          contentFit="cover"
          recyclingKey={file.key}
          onError={() => setFailed(true)}
        />
      ) : (
        <Icon name={file.kind === "video" ? "videocam" : file.kind === "photo" ? "image" : "document-text"} size={Math.round(size * 0.5)} color={tokens.mutedForeground} />
      )}
      {picture && file.kind === "video" ? (
        <View style={{ position: "absolute", width: size, height: size, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.25)" }}>
          <Icon name="play" size={Math.round(size * 0.4)} color="#ffffff" />
        </View>
      ) : null}
    </View>
  );
});

/**
 * Hands out the files one after another, round and round. The ring shows only
 * a few at a time; each one that has had its turn makes room for the next, so
 * the run reads as a stream through the library, not the same few on a loop.
 */
function useFileFeed(files: RingFile[], start: number): () => RingFile {
  const latest = useRef(files);
  const cursor = useRef(start);
  useEffect(() => {
    latest.current = files;
  }, [files]);
  return useCallback(() => {
    const list = latest.current;
    const file = list[cursor.current % list.length];
    cursor.current += 1;
    return file;
  }, []);
}

/**
 * One place on the orbit. Its file fades in, is looked at, gets its tick, and
 * fades out - then the next file from the feed takes the place.
 */
function OrbitSlot({ initial, next, index, count, radius, box, spin, reduced }: {
  initial: RingFile; next: () => RingFile; index: number; count: number; radius: number; box: number; spin: SharedValue<number>; reduced: boolean;
}) {
  const { tokens } = useColorTheme();
  const [turn, setTurn] = useState({ n: 0, file: initial });
  const fade = useSharedValue(reduced ? 1 : 0);
  const tick = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (reduced) return;
    const swap = () => setTurn((t) => ({ n: t.n + 1, file: next() }));
    // The first files arrive one after another round the ring; after that each
    // place runs on its own clock.
    const wait = turn.n === 0 ? CHECK_APPEAR_DELAY_MS + index * (CHECK_TURN_MS / Math.max(1, count)) : 0;
    tick.value = 0;
    fade.value = 0;
    fade.value = withDelay(
      wait,
      withSequence(
        withTiming(1, { duration: 300 }),
        withTiming(1, { duration: CHECK_LOOK_MS + 260 + CHECK_HOLD_MS }),
        withTiming(0, { duration: 300 }, (done) => {
          if (done) scheduleOnRN(swap);
        }),
      ),
    );
    tick.value = withDelay(wait + 300 + CHECK_LOOK_MS, withTiming(1, { duration: 260 }));
    return () => {
      cancelAnimation(fade);
      cancelAnimation(tick);
    };
  }, [count, fade, index, next, reduced, tick, turn.n]);
  const upright = useAnimatedStyle(() => ({ opacity: fade.value, transform: [{ rotate: `${-spin.value}deg` }, { scale: 0.85 + 0.15 * fade.value }] }));
  const tickStyle = useAnimatedStyle(() => ({ opacity: tick.value, transform: [{ scale: 0.5 + 0.5 * tick.value }] }));
  const angle = (index / count) * 2 * Math.PI;
  const cx = box / 2 + radius * Math.cos(angle);
  const cy = box / 2 + radius * Math.sin(angle);
  return (
    // rtl-ok: mirrored (a circle: the same either way)
    <Animated.View style={[{ position: "absolute", left: cx - TILE / 2, top: cy - TILE / 2, width: TILE, height: TILE }, upright]}>
      <FileTile file={turn.file} size={TILE} />
      <Animated.View
        testID="ring-file-tick"
        style={[
          // rtl-ok: mirrored (a badge on the tile's corner, decoration only)
          { position: "absolute", right: -4, bottom: -4, width: TICK, height: TICK, borderRadius: TICK / 2, backgroundColor: tokens.primary, alignItems: "center", justifyContent: "center" },
          tickStyle,
        ]}
      >
        <Icon name="checkmark" size={10} color={tokens.primaryForeground} strokeWidth={3.2} />
      </Animated.View>
    </Animated.View>
  );
}

function CheckingFiles({ files, box, radius }: { files: RingFile[]; box: number; radius: number }) {
  const { tokens } = useColorTheme();
  const reduced = useReducedMotion();
  const spin = useSharedValue(0);
  const sweep = useSharedValue(0);
  const appear = useSharedValue(0);
  const slots = Math.min(ORBIT_SLOTS, files.length);
  const next = useFileFeed(files, slots);
  useEffect(() => {
    appear.value = withDelay(CHECK_APPEAR_DELAY_MS, withTiming(1, { duration: 350 }));
    if (!reduced) {
      spin.value = withRepeat(withTiming(360, { duration: ORBIT_MS, easing: Easing.linear }), -1, false);
      sweep.value = withRepeat(withTiming(360, { duration: SWEEP_MS, easing: Easing.linear }), -1, false);
    }
    return () => {
      cancelAnimation(appear);
      cancelAnimation(spin);
      cancelAnimation(sweep);
    };
  }, [appear, reduced, spin, sweep]);
  const layer = useAnimatedStyle(() => ({ opacity: appear.value }));
  const orbit = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));
  const sweepStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${sweep.value}deg` }] }));
  const circumference = 2 * Math.PI * radius;
  return (
    <Animated.View testID="ring-files-checking" pointerEvents="none" style={[{ position: "absolute", width: box, height: box }, layer]}>
      <Svg width={box} height={box} style={{ position: "absolute" }}>
        {/* rtl-ok: centering */}
        <Circle cx={box / 2} cy={box / 2} r={radius} stroke={tokens.border} strokeWidth={1.5} strokeDasharray="2 9" fill="none" />
      </Svg>
      {reduced ? null : (
        <Animated.View style={[{ position: "absolute", width: box, height: box }, sweepStyle]}>
          <Svg width={box} height={box}>
            {/* rtl-ok: centering */}
            <Circle cx={box / 2} cy={box / 2} r={radius} stroke={tokens.primary} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={`${Math.round(circumference * 0.09)} ${Math.round(circumference)}`} fill="none" />
          </Svg>
        </Animated.View>
      )}
      <Animated.View style={[{ position: "absolute", width: box, height: box }, orbit]}>
        {Array.from({ length: slots }, (_, i) => (
          <OrbitSlot key={i} initial={files[i]} next={next} index={i} count={slots} radius={radius} box={box} spin={spin} reduced={reduced} />
        ))}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * One file's single trip into the ring: it appears outside, is drawn in,
 * crosses the ring's stroke and shrinks into it, and the ring flashes where it
 * went in. Then it is gone for good - the next trip is a new file.
 */
function FlyingFile({ file, angle, box, from, ring }: { file: RingFile; angle: number; box: number; from: number; ring: number }) {
  const { tokens } = useColorTheme();
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withTiming(1, { duration: FLY_MS, easing: Easing.linear });
    return () => cancelAnimation(p);
  }, [p]);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // The file is gone before the core's edge: one drawn over the core showed
  // above the pause button on Android, where the core's elevation does not
  // lift it over an animated sibling.
  const gone = ring - RING_ENTRY_DEPTH;
  const tileStyle = useAnimatedStyle(() => {
    const t = p.value;
    let dist: number;
    let opacity: number;
    let scale: number;
    if (t <= FLY_APPROACH) {
      // Drawn in: slow at first, quicker as it nears the ring.
      const u = t / FLY_APPROACH;
      dist = from - (from - ring) * (0.3 * u + 0.7 * u * u);
      opacity = Math.min(1, t / 0.1);
      scale = 0.8 + 0.2 * Math.min(1, t / 0.1);
    } else if (t <= FLY_APPROACH + FLY_ENTER) {
      const u = (t - FLY_APPROACH) / FLY_ENTER;
      dist = ring - (ring - gone) * u;
      opacity = 1 - u;
      scale = 1 - 0.75 * u;
    } else {
      dist = gone;
      opacity = 0;
      scale = 0.25;
    }
    return {
      opacity,
      // rtl-ok: mirrored (files converge on the centre from every side)
      transform: [{ translateX: cos * dist }, { translateY: sin * dist }, { scale }],
    };
  });
  const flashStyle = useAnimatedStyle(() => {
    const u = Math.min(1, Math.max(0, (p.value - FLY_APPROACH) / (1 - FLY_APPROACH)));
    return {
      opacity: u === 0 ? 0 : 0.9 * (1 - u),
      // rtl-ok: mirrored (the flash sits where the file crossed the ring)
      transform: [{ translateX: cos * ring }, { translateY: sin * ring }, { scale: 0.4 + 1.4 * u }],
    };
  });
  return (
    <>
      <Animated.View
        // rtl-ok: centering
        style={[{ position: "absolute", left: box / 2 - FLASH / 2, top: box / 2 - FLASH / 2, width: FLASH, height: FLASH, borderRadius: FLASH / 2, backgroundColor: tokens.primary }, flashStyle]}
      />
      {/* rtl-ok: centering */}
      <Animated.View style={[{ position: "absolute", left: box / 2 - TILE / 2, top: box / 2 - TILE / 2, width: TILE, height: TILE }, tileStyle]}>
        <FileTile file={file} size={TILE} />
      </Animated.View>
    </>
  );
}

function UploadingFiles({ files, box, radius, ring }: { files: RingFile[]; box: number; radius: number; ring: number }) {
  const reduced = useReducedMotion();
  const next = useFileFeed(files, 0);
  const [flights, setFlights] = useState<{ id: number; file: RingFile }[]>([]);
  useEffect(() => {
    if (reduced) return;
    let id = 0;
    const launch = () => {
      const n = id++;
      const file = next();
      // A trip lasts FLY_MS; older ones are finished and leave.
      setFlights((fs) => [...fs.filter((f) => n - f.id < FLIGHTS_LIVE), { id: n, file }]);
    };
    launch();
    const timer = setInterval(launch, FLY_STAGGER_MS);
    return () => clearInterval(timer);
  }, [next, reduced]);
  if (reduced) return <WaitingFiles files={files} box={box} radius={radius} dim={1} testID="ring-files-uploading" />;
  return (
    <View testID="ring-files-uploading" pointerEvents="none" style={{ position: "absolute", width: box, height: box }}>
      {flights.map((f) => (
        <FlyingFile
          key={f.id}
          file={f.file}
          // Each trip comes in from a new side, spread evenly round the ring.
          angle={f.id * GOLDEN_ANGLE - Math.PI / 2}
          box={box}
          from={box / 2}
          ring={ring}
        />
      ))}
    </View>
  );
}

function WaitingFiles({ files, box, radius, dim = 0.45, testID = "ring-files-waiting" }: { files: RingFile[]; box: number; radius: number; dim?: number; testID?: string }) {
  return (
    <View testID={testID} pointerEvents="none" style={{ position: "absolute", width: box, height: box }}>
      {files.slice(0, WAIT_AT.length).map((f, i) => (
        <View
          key={f.key}
          style={{
            position: "absolute",
            left: box / 2 + WAIT_AT[i][0] * radius - TILE / 2, // rtl-ok: mirrored (placed around a circle)
            top: box / 2 + WAIT_AT[i][1] * radius - TILE / 2,
            opacity: dim,
          }}
        >
          <FileTile file={f} size={TILE} />
        </View>
      ))}
    </View>
  );
}

export function RingFiles({ mode, files, box, radius, ring }: {
  mode: RingFilesMode;
  files: RingFile[];
  /** The square the ring is centred in. */
  box: number;
  /** Distance from the centre to the middle of a circling file. */
  radius: number;
  /** Distance from the centre to the middle of the ring's stroke, where uploading files go in. */
  ring: number;
}) {
  if (mode === "none" || files.length === 0) return null;
  if (mode === "checking") return <CheckingFiles files={files} box={box} radius={radius} />;
  if (mode === "uploading") return <UploadingFiles files={files} box={box} radius={radius} ring={ring} />;
  return <WaitingFiles files={files} box={box} radius={radius} />;
}
