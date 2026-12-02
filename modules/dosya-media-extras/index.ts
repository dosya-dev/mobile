import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

interface MediaExtrasBackupNative {
  /**
   * iOS: set NSURLIsExcludedFromBackupKey on a file or directory (a directory's
   * contents follow it) and read it back. Resolves with the value now on disk.
   * Absent from builds made before offline files existed.
   */
  setExcludedFromBackup?(uri: string, excluded: boolean): Promise<boolean>;
}

/**
 * Keep a path out of iCloud and Finder backups.
 *
 * Null when the answer is unknown: not iOS (Android excludes through its backup
 * rules - plugins/withOfflineBackupRules.js), no native module (Expo Go, jest),
 * or a JS bundle newer than the installed binary. The caller decides how loud
 * an unknown should be; this never throws.
 */
export async function setExcludedFromBackup(uri: string, excluded = true): Promise<boolean | null> {
  if (Platform.OS !== "ios") return null;
  const native = requireOptionalNativeModule<MediaExtrasBackupNative>("DosyaMediaExtras");
  if (!native || typeof native.setExcludedFromBackup !== "function") return null;
  try {
    return await native.setExcludedFromBackup(uri, excluded);
  } catch {
    return false;
  }
}

interface MediaExtrasAirPlayNative {
  /** iOS: open the system AirPlay picker. Absent from builds made before casting. */
  showAirPlayPicker?(preferVideo: boolean): Promise<boolean>;
}

/**
 * Open iOS's AirPlay picker. False when it could not be shown: not iOS, or a
 * binary older than the picker bridge, where the caller points the user at
 * Control Center instead.
 */
export async function showAirPlayPicker(preferVideo: boolean): Promise<boolean> {
  if (Platform.OS !== "ios") return false;
  const native = requireOptionalNativeModule<MediaExtrasAirPlayNative>("DosyaMediaExtras");
  if (!native || typeof native.showAirPlayPicker !== "function") return false;
  try {
    return await native.showAirPlayPicker(preferVideo);
  } catch {
    return false;
  }
}

interface MediaExtrasRangeNative {
  /** Copy `length` bytes from `position` of a file (on Android also a content URI) into `targetPath`. Absent from older binaries. */
  copyRange?(sourceUri: string, position: number, length: number, targetPath: string): Promise<boolean>;
}

/**
 * Copy a byte range of a file into another file without the bytes passing
 * through JavaScript. `targetUri` is a file:// URI in the app's own storage.
 *
 * False when it was not done: no native module (Expo Go, jest), a binary older
 * than the bridge, or a source that could not be read that far. The caller
 * then stages the part the old way. Never throws.
 */
export async function copyRange(sourceUri: string, position: number, length: number, targetUri: string): Promise<boolean> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") return false;
  const native = requireOptionalNativeModule<MediaExtrasRangeNative>("DosyaMediaExtras");
  if (!native || typeof native.copyRange !== "function") return false;
  try {
    return (await native.copyRange(sourceUri, position, length, targetUri.replace(/^file:\/\//, ""))) === true;
  } catch {
    return false;
  }
}
