import { Platform } from "react-native";
import * as Application from "expo-application";

/**
 * The device id sent with an email sign-up, for the API's sign-up cooldown
 * (apps/api/src/lib/signup-cooldown.ts, which hashes it before storing).
 * Android ID survives an app reinstall; the iOS vendor id lasts until every
 * dosya app is removed. Never throws: "" means no id, and the server then
 * checks the network alone.
 */
export async function getDeviceSignal(): Promise<string> {
  try {
    if (Platform.OS === "android") {
      const id = Application.getAndroidId();
      return id ? `a1:${id}` : "";
    }
    if (Platform.OS === "ios") {
      const id = await Application.getIosIdForVendorAsync();
      return id ? `i1:${id}` : "";
    }
  } catch {
    /* fall through */
  }
  return "";
}
