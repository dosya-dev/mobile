import { Alert, Platform } from "react-native";
import { t } from "@/lib/i18n";
import { useToastStore } from "./toastStore";

export type ToastKind = "success" | "error" | "notice" | "copied";

/** Android 13 (API 33) and later draw their own "Copied" confirmation. */
const ANDROID_OWN_COPY_NOTICE = 33;

let nextId = 1;

/**
 * Tell the user something happened.
 *
 * A success is a small message that slides in above the tab bar and leaves by
 * itself (ToastHost). It used to be a system dialog titled "Done" with an OK
 * button: every move, rename and delete stopped the app until it was tapped
 * away, to announce that nothing needed doing.
 *
 * An error stays a dialog on purpose. It has to be read, it can carry a
 * server's whole sentence, and a message drawn in the app's own view would
 * sit unseen behind any native sheet that happened to be open. So does a
 * "notice": something the user must act on (close and reopen the app), which
 * must not slide away while they are looking elsewhere.
 *
 * "copied" is a success said after writing to the clipboard. Android 13 and
 * later already confirm that themselves, so there we say nothing: two
 * messages stacked on each other saying the same thing is worse than one.
 */
export function toast(message: string, kind: ToastKind = "success"): void {
  if (kind === "copied") {
    if (Platform.OS === "android" && Number(Platform.Version) >= ANDROID_OWN_COPY_NOTICE) return;
    kind = "success";
  }
  if (kind !== "success" || useToastStore.getState().hosts === 0) {
    Alert.alert(kind === "error" ? t("report-problem.label.diagnosticError") : t("common.done"), message);
    return;
  }
  useToastStore.setState({ current: { id: nextId++, message } });
}
