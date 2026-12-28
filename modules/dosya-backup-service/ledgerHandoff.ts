import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { BackupServiceNative } from "./index";

/**
 * Takes the ledger file for JS, and waits until the worker's native pass has
 * let go of it. Both live in one process with a SQLite library each, and the
 * file must never be open in both (see openAtHome in src/backup/ledger.ts).
 *
 * The native side stops a pass that is running, releases its leases, closes
 * its handle and only then answers; it opens the file again no sooner than
 * this JS host is gone. It has to answer in every case: the ledger, and with
 * it the Backup screen, waits here. True once JS has the file; false at once on iOS and on a binary
 * without the function, where the worker never opens it.
 *
 * In a file of its own because the ledger needs nothing else of the module.
 */
export async function ledgerHandoffSafe(): Promise<boolean> {
  try {
    if (Platform.OS !== "android") return false;
    const native = requireOptionalNativeModule<Pick<BackupServiceNative, "ledgerHandoff">>("DosyaBackupService");
    if (typeof native?.ledgerHandoff !== "function") return false;
    await native.ledgerHandoff();
    return true;
  } catch {
    // Not a reason to leave the app without its ledger.
    return false;
  }
}
