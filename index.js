// crypto.getRandomValues / randomUUID for Hermes - must precede every other import.
import "./src/vault/cryptoGlobal";
// Intl.PluralRules fallback for Hermes builds that lack it or ignore the locale.
import "./src/i18n/intl-setup";
import "expo-router/entry";
import { AppRegistry } from "react-native";
import TrackPlayer from "react-native-track-player";
import { playbackService } from "./src/player/service";
import { installCarPlayBrowseScreen } from "./src/incar/browseScreen";
import { installCarPlayNowPlaying } from "./src/incar/nowPlayingScreen";
import { installHistoryHooks } from "./src/incar/historyHooks";
import { startPlaysReporter } from "./src/music/playsReporter";
import { useWorkspaceStore } from "./src/files/workspaceStore";
import { installVoiceSearch } from "./src/incar/voice";
import { installAppLockForExtensions } from "./src/filesProvider/appLock";
import { logIntlProbe } from "./src/i18n/intl-probe";
import { personasHeadlessTask } from "./src/personas/device/background";
// Android: the backup WorkManager worker delivers its event to a headless
// process that never mounts the React tree (app/_layout.tsx, which also
// imports this module, is not evaluated there). The task has to be defined
// before TaskManager hands the event over, so the module runs at startup here
// as well. It also subscribes to the windows our own scheduler opens (the
// Android worker's, iOS's charge and refresh windows), which are buffered
// natively until something listens. Importing it twice is harmless: defineBackupTask() is idempotent.
import "./src/backup/background";

// Must be registered at module scope, before any UI mounts - RNTP spawns this
// as a headless task that keeps handling lock-screen events in the background.
TrackPlayer.registerPlaybackService(() => playbackService);

// Android: the Personas WorkManager worker starts this headless task with the
// app closed (modules/dosya-personas-background), so it must be registered at
// module scope, before any UI mounts. Importing ./src/personas/device/background
// also connects the native windows to the runner (definePersonasBackground), so
// a cold background start on either platform listens before native flushes
// the window it buffered.
AppRegistry.registerHeadlessTask("DosyaPersonasRead", () => personasHeadlessTask);

// Android: held by the backup worker for as long as its window is open. It does
// nothing itself. React Native fires no timers in the background without an
// active headless task, and every deadline in the window is a timer. The native
// side finishes it when the window ends.
AppRegistry.registerHeadlessTask("DosyaBackupWindow", () => () => new Promise(() => {}));

// No-op on Android (isCarPlaySupported() gates it internally). On iOS this
// registers the CarPlay connect/disconnect handlers before any UI mounts, so
// a cold launch straight into a connected car is covered, not just a launch
// from the home screen.
installCarPlayBrowseScreen();
installCarPlayNowPlaying();
installHistoryHooks();
// Music play counts (30 s of listening, Music queues only) and clearing a Music
// queue when the workspace changes - same lifetime as the history hooks.
startPlaysReporter(() => useWorkspaceStore.getState().activeId);
installVoiceSearch();
// App lock for the surfaces outside the React tree that hold their own session:
// the Files location, the Messages and share extensions, and the Android file
// picker. At module scope so a launch that never mounts the gate (a background
// task, CarPlay) still reports "not unlocked".
installAppLockForExtensions();

if (__DEV__) logIntlProbe();
