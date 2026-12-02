import { memo, useEffect, useState } from "react";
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
const TICK_CYCLE_MS = 6_000;
const FLY_MS = 3_600;
const FLY_STAGGER_MS = 600;

/** Where each file starts its flight, as a fraction of the orbit radius. */
const FLY_FROM: ReadonlyArray<readonly [number, number]> = [
  [-0.89, -0.7],
  [0.88, -0.76],
  [-0.91, 0.56],
  [0.89, 0.5],
  [-0.24, -0.95],
  [0.27, 0.95],
];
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

/** One file on the orbit: carried round by its parent, turned back so it stays upright, ticked in turn. */
function OrbitFile({ file, index, count, radius, box, spin, reduced }: {
  file: RingFile; index: number; count: number; radius: number; box: number; spin: SharedValue<number>; reduced: boolean;
}) {
  const { tokens } = useColorTheme();
  const tick = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (reduced) return;
    const shown = TICK_CYCLE_MS * 0.6;
    tick.value = withDelay(
      CHECK_APPEAR_DELAY_MS + 400 + index * (TICK_CYCLE_MS / Math.max(1, count)),
      withRepeat(
        withSequence(
          withTiming(1, { duration: 260 }),
          withTiming(1, { duration: shown }),
          withTiming(0, { duration: 300 }),
          withTiming(0, { duration: TICK_CYCLE_MS - shown - 560 }),
        ),
        -1,
        false,
      ),
    );
    return () => cancelAnimation(tick);
  }, [count, index, reduced, tick]);
  const upright = useAnimatedStyle(() => ({ transform: [{ rotate: `${-spin.value}deg` }] }));
  const tickStyle = useAnimatedStyle(() => ({ opacity: tick.value, transform: [{ scale: 0.5 + 0.5 * tick.value }] }));
  const angle = (index / count) * 2 * Math.PI;
  const cx = box / 2 + radius * Math.cos(angle);
  const cy = box / 2 + radius * Math.sin(angle);
  return (
    // rtl-ok: mirrored (a circle: the same either way)
    <Animated.View style={[{ position: "absolute", left: cx - TILE / 2, top: cy - TILE / 2, width: TILE, height: TILE }, upright]}>
      <FileTile file={file} size={TILE} />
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
        {files.map((f, i) => (
          <OrbitFile key={f.key} file={f} index={i} count={files.length} radius={radius} box={box} spin={spin} reduced={reduced} />
        ))}
      </Animated.View>
    </Animated.View>
  );
}

/** One file flying from the edge into the centre of the ring, over and over. */
function FlyingFile({ file, index, box, radius }: { file: RingFile; index: number; box: number; radius: number }) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withDelay(index * FLY_STAGGER_MS, withRepeat(withTiming(1, { duration: FLY_MS, easing: Easing.linear }), -1, false));
    return () => cancelAnimation(p);
  }, [index, p]);
  const from = FLY_FROM[index % FLY_FROM.length];
  const fx = from[0] * radius;
  const fy = from[1] * radius;
  const style = useAnimatedStyle(() => {
    const t = p.value;
    // Two legs. The approach takes most of the cycle, so the file is plainly
    // seen travelling: from ~150 pt out to the ring's stroke (100 pt), eased
    // in and out. Then it crosses the stroke and is gone before the core's
    // edge (78 pt) - a file that kept going was drawn over the pause button
    // on Android, where the core's elevation does not put it above an
    // animated sibling. The rest of the cycle it waits, unseen, for its turn.
    const APPROACH = 0.6;
    const CROSS = 0.16;
    let travelled: number; // 0 at the start, 1 at the centre
    let opacity: number;
    let scale: number;
    if (t <= APPROACH) {
      const u = t / APPROACH;
      const eased = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
      travelled = 0.36 * eased;
      opacity = Math.min(1, t / 0.08);
      scale = 1;
    } else if (t <= APPROACH + CROSS) {
      const u = (t - APPROACH) / CROSS;
      travelled = 0.36 + 0.14 * u;
      opacity = 1 - u;
      scale = 1 - 0.35 * u;
    } else {
      travelled = 0.5;
      opacity = 0;
      scale = 0.65;
    }
    return {
      opacity,
      transform: [
        // rtl-ok: mirrored (files converge on the centre from every side)
        { translateX: fx * (1 - travelled) },
        { translateY: fy * (1 - travelled) },
        { scale },
      ],
    };
  });
  return (
    // rtl-ok: centering
    <Animated.View style={[{ position: "absolute", left: box / 2 - TILE / 2, top: box / 2 - TILE / 2, width: TILE, height: TILE }, style]}>
      <FileTile file={file} size={TILE} />
    </Animated.View>
  );
}

function UploadingFiles({ files, box, radius }: { files: RingFile[]; box: number; radius: number }) {
  const reduced = useReducedMotion();
  if (reduced) return <WaitingFiles files={files} box={box} radius={radius} dim={1} testID="ring-files-uploading" />;
  // Always a full set of flights: with one file left in the queue the ring
  // would otherwise show a single tile every few seconds.
  const slots = FLY_FROM.map((_, i) => files[i % files.length]);
  return (
    <View testID="ring-files-uploading" pointerEvents="none" style={{ position: "absolute", width: box, height: box }}>
      {slots.map((f, i) => (
        <FlyingFile key={`${i}:${f.key}`} file={f} index={i} box={box} radius={radius} />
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

export function RingFiles({ mode, files, box, radius }: {
  mode: RingFilesMode;
  files: RingFile[];
  /** The square the ring is centred in. */
  box: number;
  /** Distance from the centre to the middle of a circling file. */
  radius: number;
}) {
  if (mode === "none" || files.length === 0) return null;
  if (mode === "checking") return <CheckingFiles files={files} box={box} radius={radius} />;
  if (mode === "uploading") return <UploadingFiles files={files} box={box} radius={radius} />;
  return <WaitingFiles files={files} box={box} radius={radius} />;
}
