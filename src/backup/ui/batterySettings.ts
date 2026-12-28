import * as Device from "expo-device";
import * as PersonasBackground from "../../../modules/dosya-personas-background";

/**
 * Android's battery-optimisation list, when the module offers the deep link
 * (newer builds); the app's own settings page otherwise. A bundle on an
 * older binary must never call a function that is not there.
 */
export async function openBatterySettings(): Promise<void> {
  const direct = (PersonasBackground as { openBatterySettings?: () => Promise<void> }).openBatterySettings;
  if (typeof direct === "function") {
    await direct();
    return;
  }
  await PersonasBackground.openAppSettings("batteryOptimized");
}

/** Samsung puts apps nobody opened for three days to sleep, on top of Android's own limits. */
export function isSamsung(manufacturer: string | null = Device.manufacturer): boolean {
  return (manufacturer ?? "").trim().toLowerCase() === "samsung";
}
