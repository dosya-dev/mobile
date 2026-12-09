import { Alert, Platform } from "react-native";
import { t } from "@/lib/i18n";
import { useToastStore, type ToastAction } from "./toastStore";

export type { ToastAction };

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
 *
 * A success may carry one `action` (Undo, Open): a button on the message,
 * which stays up longer so there is time to reach it. With no host on screen
 * the dialog carries it as a button instead.
 */
export function toast(message: string, kind: ToastKind = "success", action?: ToastAction): void {
  if (kind === "copied") {
    if (Platform.OS === "android" && Number(Platform.Version) >= ANDROID_OWN_COPY_NOTICE) return;
    kind = "success";
  }
  if (kind !== "success" || useToastStore.getState().hosts === 0) {
    const title = kind === "error" ? t("report-problem.label.diagnosticError") : t("common.done");
    if (action) Alert.alert(title, message, [{ text: action.label, onPress: action.onPress }, { text: t("common.close"), style: "cancel" }]);
    else Alert.alert(title, message);
    return;
  }
  useToastStore.setState({ current: action ? { id: nextId++, message, action } : { id: nextId++, message } });
}
